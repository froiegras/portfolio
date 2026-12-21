import React, { Suspense, useMemo, useRef, useState, useCallback, useEffect } from 'react';
import { useGLTF, useProgress, OrbitControls, useHelper, useTexture } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import './Room.css';

const SCREEN_NIGHT = '/assets/room/screen-night.webp';
const SCREEN_DAY = '/assets/room/screen-day.webp';

const SHOTS = {
  room: { pos: [-0.07, 1.27, 2.65], look: [0, 1.15, -1.45] },
  monitor: { pos: [-0.06, 1.21, 1.27], look: [0, 1.15, -1.45] },
};

const SCREEN_PLANE = {
  fitW: 0.92,
  fitH: 0.85,
  lift: 0.003,
  shiftY: 0,
  flip: false,
};

function CameraRig({ entering, onArrived, shotRef }) {
  const look = useRef(new THREE.Vector3(...SHOTS.room.look));
  const target = useRef(new THREE.Vector3());
  const arrived = useRef(false);

  useFrame((state, delta) => {
    const { camera, pointer } = state;
    const shot = entering ? shotRef?.current || SHOTS.monitor : SHOTS.room;
    const sway = entering ? 0 : 1;
    const speed = entering ? 1 : 2;

  target.current.set(
    shot.pos[0] + pointer.x * 0.15 * sway,
    shot.pos[1] + pointer.y * 0.08 * sway,
    shot.pos[2]
  );

    camera.position.x = THREE.MathUtils.damp(camera.position.x, target.current.x, speed, delta);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, target.current.y, speed, delta);
    camera.position.z = THREE.MathUtils.damp(camera.position.z, target.current.z, speed, delta);

    look.current.x = THREE.MathUtils.damp(look.current.x, shot.look[0], speed, delta);
    look.current.y = THREE.MathUtils.damp(look.current.y, shot.look[1], speed, delta);
    look.current.z = THREE.MathUtils.damp(look.current.z, shot.look[2], speed, delta);
    camera.lookAt(look.current);

    if (entering && !arrived.current && camera.position.distanceTo(target.current) < 0.03) {
      arrived.current = true;
      onArrived();
    }
  });

  return null;
}
const TABLE_URL = '/assets/room/table.glb';
const MONITOR_URL = '/assets/room/monitor.glb';

const SHELF = { enabled: true, height: 0.05, width: 1.2, depth: 0.5, color: '#3a2f27' };
const WALL_SHELF = {
  enabled: true,
  width: 1.2,
  depth: 0.2,
  thickness: 0.03,
  clearance: 0.5,
  nudgeX: 0,
  color: '#4a3b30',
};
const MONITOR_NUDGE = { x: 0, z: 0 };
const MONITOR_SCALE = 1;
const MONITOR_TURN = 4.75;
const TABLE_ROT = [0, 1.57, Math.PI];
const BACK_GAP = 0;
const WALL_GAP = 0;
const MONITOR_LIFT = 0.0001;
const SHELF_LIFT = 0.2;
const LAMP = {
  color: '#ffe2b8',
  night: 1.4,
  day: 0,
  rise: 0.5,
  forward: -0.1,
  angle: 0.6,
  penumbra: 0.9,
  visible: true,
};

const round2 = (n) => Math.round(n * 100) / 100;
const fmt = (v) => v.toArray().map(round2);

function firstMesh(obj) {
  let found = null;
  obj?.traverse((o) => {
    if (!found && o.isMesh) found = o;
  });
  return found;
}

function prepare(tex, aspect, flipY, gl) {
  tex.flipY = flipY;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy());
  fitCover(tex, aspect);
}

function fitCover(tex, meshAspect) {
  const { width, height } = tex.image;
  const imgAspect = width / height;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  if (imgAspect > meshAspect) {
    const r = meshAspect / imgAspect;
    tex.repeat.set(r, 1);
    tex.offset.set((1 - r) / 2, 0);
  } else {
    const r = imgAspect / meshAspect;
    tex.repeat.set(1, r);
    tex.offset.set(0, (1 - r) / 2);
  }
  tex.needsUpdate = true;
}

function findPanel(monitor) {
  const clone = monitor.clone();
  clone.updateMatrixWorld(true);

  let best = null;
  clone.traverse((o) => {
    if (!o.isMesh) return;
    const box = new THREE.Box3().setFromObject(o);
    const size = box.getSize(new THREE.Vector3());
    const [a, b] = [size.x, size.y, size.z].sort((p, q) => q - p);
    if (!best || a * b > best.area) best = { area: a * b, box, size };
  });
  if (!best) return null;

  const { box, size } = best;
  const axis = size.x < size.z ? 'x' : 'z';
  const dir = new THREE.Vector3(axis === 'x' ? 1 : 0, 0, axis === 'z' ? 1 : 0);
  const faceZ = (sign) =>
    dir.clone().multiplyScalar(sign).applyAxisAngle(new THREE.Vector3(0, 1, 0), MONITOR_TURN).z;
  let sign = faceZ(1) >= faceZ(-1) ? 1 : -1;
  if (SCREEN_PLANE.flip) sign = -sign;

  const S = MONITOR_SCALE;
  const centre = box.getCenter(new THREE.Vector3()).multiplyScalar(S);
  centre[axis] = (sign > 0 ? box.max[axis] : box.min[axis]) * S + sign * SCREEN_PLANE.lift;
  centre.y += SCREEN_PLANE.shiftY;

  return {
    axis,
    sign,
    position: centre.toArray(),
    size: [
      (axis === 'x' ? size.z : size.x) * S * SCREEN_PLANE.fitW,
      size.y * S * SCREEN_PLANE.fitH,
    ],
    turn: axis === 'x' ? (sign * Math.PI) / 2 : sign > 0 ? 0 : Math.PI,
  };
}

function ScreenWallpaper({ screen, monitor, day, hovered, debug }) {
  const gl = useThree((state) => state.gl);
  const [night, bright] = useTexture([SCREEN_NIGHT, SCREEN_DAY]);
  const mesh = useMemo(() => firstMesh(screen), [screen]);

  // const sig = [MONITOR_TURN, MONITOR_SCALE, ...Object.values(SCREEN_PLANE)].join();
  const panel = useMemo(() => (mesh ? null : findPanel(monitor)), [mesh, monitor]);

  const matRef = useRef(null);

  useEffect(() => {
    if (!mesh) return undefined;
    const original = mesh.material;
    const material = new THREE.MeshBasicMaterial({ toneMapped: false });
    mesh.material = material;
    matRef.current = material;
    return () => {
      mesh.material = original;
      material.dispose();
      matRef.current = null;
    };
  }, [mesh]);

  useEffect(() => {
    if (mesh) {
      const hasUV = Boolean(mesh.geometry.attributes.uv);
      if (debug) console.log(`screen wallpaper -> mesh "${mesh.name}", UV map: ${hasUV ? 'yes' : 'MISSING'}`);
      mesh.geometry.computeBoundingBox();
      const s = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
      const [a, b] = [s.x, s.y, s.z].sort((p, q) => q - p);
      prepare(night, a / b, false, gl);
      prepare(bright, a / b, false, gl);
    } else if (panel) {
      const aspect = panel.size[0] / panel.size[1];
      prepare(night, aspect, true, gl);
      prepare(bright, aspect, true, gl);
      if (debug) {
        console.log('screen plane ->', {
          thinAxis: panel.axis,
          faces: panel.sign > 0 ? `+${panel.axis}` : `-${panel.axis}`,
          imageSize: panel.size.map((n) => Math.round(n * 100) / 100),
        });
      }
    }
  }, [mesh, panel, night, bright, gl, debug]);

  useEffect(() => {
    const m = matRef.current;
    if (!m) return;
    m.map = day ? bright : night;
    m.color.setScalar(hovered ? 1 : 0.88);
    m.needsUpdate = true;
  }, [mesh, day, hovered, night, bright]);

  if (mesh || !panel) return null;

  return (
    <mesh position={panel.position} rotation-y={panel.turn}>
      <planeGeometry args={panel.size} />
      <meshBasicMaterial
        map={day ? bright : night}
        color={hovered ? '#ffffff' : '#e6e6e6'}
        toneMapped={false}
      />
    </mesh>
  );
}

function MonitorLight({ pos, aim, day, debug }) {
  const light = useRef(null);
  const target = useMemo(() => new THREE.Object3D(), []);
  const mix = useRef(day);
  const [ax, ay, az] = aim;

  useEffect(() => {
    target.position.set(ax, ay, az);
    target.updateMatrixWorld();
    if (light.current) light.current.target = target;
  }, [target, ax, ay, az]);

  useFrame((_, delta) => {
    mix.current = THREE.MathUtils.damp(mix.current, day, 2.5, delta);
    if (light.current) {
      light.current.intensity = THREE.MathUtils.lerp(LAMP.night, LAMP.day, mix.current);
    }
  });

  useHelper(debug ? light : undefined, THREE.SpotLightHelper, '#ffcc00');

  return (
    <>
      <primitive object={target} />
      <spotLight
        ref={light}
        position={pos}
        color={LAMP.color}
        angle={LAMP.angle}
        penumbra={LAMP.penumbra}
        decay={2}
        distance={0}
      />
      {LAMP.visible && (
        <mesh position={pos}>
          <boxGeometry args={[0.4, 0.02, 0.05]} />
          <meshBasicMaterial color={LAMP.color} toneMapped={false} />
        </mesh>
      )}
    </>
  );
}

function WallShelf({ position }) {
  const { width, depth, thickness, color } = WALL_SHELF;

  return (
    <group position={position}>
      <mesh>
        <boxGeometry args={[width, thickness, depth]} />
        <meshStandardMaterial color={color} roughness={0.8} />
      </mesh>

      {[-1, 1].map((side) => (
        <mesh key={side} position={[side * (width / 2 - 0.1), -(thickness / 2 + 0.05), -0.02]}>
          <boxGeometry args={[0.025, 0.1, depth - 0.04]} />
          <meshStandardMaterial color="#101114" />
        </mesh>
      ))}

      {/* TODO: Add Desktop here */}
    </group>
  );
}

function measure(object) {
  const box = new THREE.Box3().setFromObject(object);
  return {
    box,
    size: box.getSize(new THREE.Vector3()),
    center: box.getCenter(new THREE.Vector3()),
  };
}

function findByPrefix(root, pattern) {
  let found = null;
  root.traverse((o) => {
    if (!found && pattern.test(o.name)) found = o;
  });
  return found;
}

function DebugControls() {
  const ref = useRef(null);
  return (
    <OrbitControls
      ref={ref}
      makeDefault
      target={SHOTS.room.look}
      onEnd={() => {
        const c = ref.current;
        console.log(`room: { pos: [${fmt(c.object.position)}], look: [${fmt(c.target)}] },`);
      }}
    />
  );
}

function useSceneDay() {
  const read = () =>
    document.documentElement.getAttribute('data-theme') === 'light' ? 1 : 0;
  const [day, setDay] = useState(read);

  useEffect(() => {
    const observer = new MutationObserver(() => setDay(read()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  return day;
}

const CAMERA_FOV = 50;
const FILL = 1;

function RoomScene({ onScreenClick, debug, shotRef }) {
  const table = useGLTF(TABLE_URL).scene;
  const monitor = useGLTF(MONITOR_URL).scene;
  const screen = useMemo(() => findByPrefix(monitor, /^screen/i), [monitor]);
  const [hovered, setHovered] = useState(false);
  const day = useSceneDay();
  const monitorRef = useRef(null);
  const aspect = useThree((state) => state.size.width / state.size.height);

  const sizes = useMemo(() => {
    table.rotation.set(...TABLE_ROT);

    const sized = monitor.clone();
    sized.scale.setScalar(MONITOR_SCALE);

    const turned = sized.clone();
    turned.rotation.y = MONITOR_TURN;

    return { t: measure(table), m: measure(sized), footprint: measure(turned).size };
  }, [table, monitor]);

  const { t, m, footprint } = sizes;
  const shelfH = SHELF.enabled ? SHELF.height : 0;
  const rearDepth = Math.max(footprint.z, SHELF.enabled ? SHELF.depth : 0);
  const shelfBottom = t.box.max.y + SHELF_LIFT;

  const x = t.center.x + MONITOR_NUDGE.x;
  const z = t.box.min.z + BACK_GAP + rearDepth / 2 + MONITOR_NUDGE.z;
  const floorY = t.box.min.y;
  const wallZ = t.box.min.z - WALL_GAP;
  const shelfY = shelfBottom + shelfH / 2;
  const monitorBase = shelfBottom + shelfH + MONITOR_LIFT;

  const monitorTop = monitorBase + m.size.y;
  const wallShelfPos = [
    x + WALL_SHELF.nudgeX,
    monitorTop + WALL_SHELF.clearance + WALL_SHELF.thickness / 2,
    wallZ + WALL_SHELF.depth / 2 + 0.005,
  ];

  const isScreen = (e) => !screen || /^screen/i.test(e.object.name);

  useEffect(() => {
    document.body.style.cursor = hovered ? 'pointer' : 'auto';
    return () => { document.body.style.cursor = 'auto'; };
  }, [hovered]);

  useEffect(() => {
    const mat = screen?.material;
    if (!mat || !('emissiveIntensity' in mat)) return undefined;
    const base = mat.emissiveIntensity;
    mat.emissiveIntensity = hovered ? base * 1.6 : base;
    return () => { mat.emissiveIntensity = base; };
  }, [hovered, screen]);

  useEffect(() => {
    if (!debug) return;
    console.log('table   size', fmt(t.size), 'min', fmt(t.box.min), 'max', fmt(t.box.max));
    console.log('monitor size', fmt(m.size), 'min', fmt(m.box.min), 'max', fmt(m.box.max));
    console.log(screen ? `Screen mesh found: "${screen.name}"` : 'No Screen mesh: any click on the monitor will enter');
  }, [debug, t, m, screen]);

  useEffect(() => {
    const group = monitorRef.current;
    if (!group || !shotRef) return;
    group.updateWorldMatrix(true, true);

    let best = null;
    (screen ? firstMesh(screen) : group).traverse((o) => {
      if (!o.isMesh) return;
      const box = new THREE.Box3().setFromObject(o);
      const size = box.getSize(new THREE.Vector3());
      const [a, b] = [size.x, size.y, size.z].sort((p, q) => q - p);
      if (!best || a * b > best.area) best = { area: a * b, box, size };
    });
    if (!best) return;

    const { box, size } = best;
    const centre = box.getCenter(new THREE.Vector3());
    const axis = size.x < size.z ? 'x' : 'z';
    const other = axis === 'x' ? 'z' : 'x';
    const sign = SHOTS.room.pos[axis] >= centre[axis] ? 1 : -1;
    const face = sign > 0 ? box.max[axis] : box.min[axis];

    const halfFov = THREE.MathUtils.degToRad(CAMERA_FOV) / 2;
    const distH = size.y / 2 / Math.tan(halfFov);
    const distW = size[other] / 2 / (Math.tan(halfFov) * aspect);

    const STOP_PADDING = 0.25;
    const MIN_DIST = 0.35;

    const rawDist = Math.max(distH, distW) * FILL + STOP_PADDING;
    const dist = Math.max(MIN_DIST, rawDist);

    const pos = centre.clone();
    pos[axis] = face + sign * dist;
    const look = centre.clone();
    look[axis] = face;

    const roomDirZ = Math.sign(SHOTS.room.pos[2] - look.z) || 1;
    const offsetZ = Math.abs(pos.z - look.z);
    pos.z = look.z + roomDirZ * Math.max(offsetZ, 0.45);

    shotRef.current = { pos: pos.toArray(), look: look.toArray() };
    if (debug) {
      const r = (n) => Math.round(n * 100) / 100;
      console.log('zoom shot ->', { pos: pos.toArray().map(r), look: look.toArray().map(r), facing: `${sign > 0 ? '+' : '-'}${axis}` });
    }
  });

  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position={[t.center.x, floorY, t.center.z]}>
        <planeGeometry args={[30, 30]} />
        <meshStandardMaterial color="#1f2026" />
      </mesh>
      <mesh position={[t.center.x, floorY + 2, wallZ]}>
        <planeGeometry args={[14, 4]} />
        <meshStandardMaterial color={debug ? '#4a5a7a' : '#2a2b32'} side={THREE.DoubleSide} />
      </mesh>

      <primitive object={table} />

      {SHELF.enabled && (
        <mesh position={[x, shelfY, z]}>
          <boxGeometry args={[SHELF.width, SHELF.height, SHELF.depth]} />
          <meshStandardMaterial color={SHELF.color} roughness={0.8} />
        </mesh>
      )}
      {WALL_SHELF.enabled && <WallShelf position={wallShelfPos} />}

      <group
        ref={monitorRef}
        position={[x, monitorBase, z]}
        rotation-y={MONITOR_TURN}
        onClick={(e) => { if (isScreen(e)) { e.stopPropagation(); onScreenClick(); } }}
        onPointerOver={(e) => { if (isScreen(e)) { e.stopPropagation(); setHovered(true); } }}
        onPointerOut={() => setHovered(false)}
      >
        <group position={[-m.center.x, -m.box.min.y, -m.center.z]}>
          <group scale={MONITOR_SCALE}>
            <primitive object={monitor} />
          </group>

          <Suspense fallback={null}>
            <RoomBoundary>
              <ScreenWallpaper
                screen={screen}
                monitor={monitor}
                day={day}
                hovered={hovered}
                debug={debug}
              />
            </RoomBoundary>
          </Suspense>
        </group>
      </group>
        <MonitorLight
          debug={debug}
          day={0}
          pos={[x, monitorBase + m.size.y + LAMP.rise, z + LAMP.forward]}
          aim={[x, monitorBase + m.size.y / 2, z]}
        />
    </group>
  );
}

useGLTF.preload(TABLE_URL);
useGLTF.preload(MONITOR_URL);

function Loader() {
  const { active, progress } = useProgress();
  if (!active) return null;
  return <div className="room-loader">Loading room… {Math.round(progress)}%</div>;
}

class RoomBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    console.warn('3D room failed to load:', error);
    this.props.onFail?.();
  }

  render() {
    return this.state.failed ? this.props.fallback ?? null : this.props.children;
  }
}

export default function Room({ onEnter }) {
  const shotRef = useRef(null);

  const [entering, setEntering] = useState(false);
  const [reduced] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );

  const start = useCallback(() => {
    if (reduced) {
      onEnter();
      return;
    }
    setEntering(true);
  }, [reduced, onEnter]);

  const [debug] = useState(() => new URLSearchParams(window.location.search).has('debug'));

  return (
    <div className={`room${entering ? ' entering' : ''}`}>
      <RoomBoundary
        onFail={debug ? undefined : onEnter}
        fallback={<p className="room-error">Couldn't load the room. Check the console.</p>}
      >
        <div className="room-canvas" aria-hidden="true">
          <Canvas camera={{ position: SHOTS.room.pos, fov: CAMERA_FOV }} dpr={[1, 2]}>
            <color attach="background" args={['#0f1014']} />
            <ambientLight intensity={0.9} />
            <directionalLight position={[1, 1, 3]} intensity={1} />
            {debug ? <DebugControls /> : <CameraRig entering={entering} onArrived={onEnter} shotRef={shotRef} />}

            <Suspense fallback={null}>
              <RoomScene debug={debug} shotRef={shotRef} onScreenClick={debug ? () => console.log('Screen clicked') : start} />
            </Suspense>
          </Canvas>
        </div>
      </RoomBoundary>

      <Loader />
      <div className="room-ui">
        <p>Click the monitor to start</p>
        <button onClick={start}>Enter the desktop</button>
      </div>
    </div>
  );
}