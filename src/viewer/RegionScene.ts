import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { RegionGridState } from '../sim-core/region/types';

export type RegionCellPickCallback = (cellIndex: number | null, isClick: boolean) => void;

const WORLD_SPAN = 2.0; // Normalized Three.js world width [-1, +1] representing spanKm

export class RegionScene {
  private container: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(44, 1, 0.01, 60);
  private controls: OrbitControls | null = null;

  private terrainMesh: THREE.Mesh | null = null;
  private skirtMesh: THREE.Mesh | null = null;
  private oceanMesh: THREE.Mesh | null = null;
  private footprintLine: THREE.LineLoop | null = null;
  private footprintSpec: { centerCol: number; centerRow: number; spanKm: number } | null = null;

  private currentState: RegionGridState | null = null;
  private exaggeration = 4;

  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private pointerDownPos = { x: 0, y: 0 };
  private pickCallback: RegionCellPickCallback | null = null;

  private animFrameId = 0;
  private active = false;
  private resizeObserver: ResizeObserver | null = null;

  constructor() {
    this.scene.background = new THREE.Color('#070c17');
    this.camera.position.set(0, 1.35, 1.85);

    const sun = new THREE.DirectionalLight('#fff5e4', 2.2);
    sun.position.set(2.4, 2.8, 1.8);
    this.scene.add(sun);

    const backFill = new THREE.DirectionalLight('#6b95cc', 0.7);
    backFill.position.set(-2.5, 1.2, -2.0);
    this.scene.add(backFill);

    const hemi = new THREE.HemisphereLight('#a6ccf5', '#1d293d', 0.85);
    this.scene.add(hemi);

    // Semi-transparent specular sea plane at 0.0m (slightly below 0 so flat beaches never z-fight)
    const oceanGeo = new THREE.PlaneGeometry(WORLD_SPAN, WORLD_SPAN);
    oceanGeo.rotateX(-Math.PI / 2);
    const oceanMat = new THREE.MeshPhysicalMaterial({
      color: '#115182',
      roughness: 0.2,
      metalness: 0.06,
      clearcoat: 0.55,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
    this.oceanMesh.position.y = -0.0004;
    this.oceanMesh.renderOrder = 2;
    this.scene.add(this.oceanMesh);
  }

  mount(container: HTMLElement): void {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.minDistance = 0.22;
    this.controls.maxDistance = 4.6;
    this.controls.target.set(0, 0.02, 0);

    this.handleResize();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    const dom = this.renderer.domElement;
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('pointerdown', this.onPointerDown);
    dom.addEventListener('pointerup', this.onPointerUp);

    if (this.active) {
      this.animate();
    }
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active) {
      this.handleResize();
      if (this.animFrameId === 0 && this.renderer) {
        this.animate();
      }
    } else if (this.animFrameId !== 0) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = 0;
    }
  }

  clear(): void {
    this.currentState = null;
    this.clearSelectionFootprint();
    if (this.terrainMesh) {
      this.scene.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
      (this.terrainMesh.material as THREE.Material).dispose();
      this.terrainMesh = null;
    }
    if (this.skirtMesh) {
      this.scene.remove(this.skirtMesh);
      this.skirtMesh.geometry.dispose();
      (this.skirtMesh.material as THREE.Material).dispose();
      this.skirtMesh = null;
    }
  }

  onCellPick(cb: RegionCellPickCallback): void {
    this.pickCallback = cb;
  }

  setOceanVisible(visible: boolean): void {
    if (this.oceanMesh) this.oceanMesh.visible = visible;
  }

  getExaggeration(): number {
    return this.exaggeration;
  }

  setExaggeration(factor: number): void {
    this.exaggeration = Math.max(1, Math.min(10, factor));
    if (this.currentState && this.terrainMesh) {
      this.updateDisplacement();
      this.rebuildSkirt();
      if (this.footprintSpec) {
        this.setSelectionFootprint(
          this.footprintSpec.centerCol,
          this.footprintSpec.centerRow,
          this.footprintSpec.spanKm,
        );
      }
    }
  }

  clearSelectionFootprint(): void {
    this.footprintSpec = null;
    if (this.footprintLine) {
      this.scene.remove(this.footprintLine);
      this.footprintLine.geometry.dispose();
      (this.footprintLine.material as THREE.Material).dispose();
      this.footprintLine = null;
    }
  }

  setSelectionFootprint(centerCol: number, centerRow: number, spanKm: number): void {
    this.footprintSpec = { centerCol, centerRow, spanKm };
    if (this.footprintLine) {
      this.scene.remove(this.footprintLine);
      this.footprintLine.geometry.dispose();
      (this.footprintLine.material as THREE.Material).dispose();
      this.footprintLine = null;
    }
    if (!this.currentState) return;

    const state = this.currentState;
    const W = state.width;
    const H = state.height;
    const scale = this.getHeightScale();
    const halfWorld = WORLD_SPAN * 0.5;
    const halfSpanCells = (spanKm * 0.5) / Math.max(0.05, state.cellSizeKm);

    const cMin = Math.max(0, centerCol - halfSpanCells);
    const cMax = Math.min(W - 1, centerCol + halfSpanCells);
    const rMin = Math.max(0, centerRow - halfSpanCells);
    const rMax = Math.min(H - 1, centerRow + halfSpanCells);

    const samplePoint = (cf: number, rf: number): THREE.Vector3 => {
      const c = Math.max(0, Math.min(W - 1, Math.round(cf)));
      const r = Math.max(0, Math.min(H - 1, Math.round(rf)));
      const idx = r * W + c;
      const elev = Math.max(0, state.bedrockMeters[idx] + state.sedimentMeters[idx]);
      const x = (cf / (W - 1)) * WORLD_SPAN - halfWorld;
      const z = (rf / (H - 1)) * WORLD_SPAN - halfWorld;
      const y = elev * scale + 0.006;
      return new THREE.Vector3(x, y, z);
    };

    const segs = 24;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < segs; i++) pts.push(samplePoint(cMin + ((cMax - cMin) * i) / segs, rMin));
    for (let i = 0; i < segs; i++) pts.push(samplePoint(cMax, rMin + ((rMax - rMin) * i) / segs));
    for (let i = 0; i < segs; i++) pts.push(samplePoint(cMax - ((cMax - cMin) * i) / segs, rMax));
    for (let i = 0; i < segs; i++) pts.push(samplePoint(cMin, rMax - ((rMax - rMin) * i) / segs));

    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color: '#38f2ff',
      transparent: true,
      opacity: 0.95,
      depthTest: true,
    });
    this.footprintLine = new THREE.LineLoop(geo, mat);
    this.footprintLine.renderOrder = 4;
    this.scene.add(this.footprintLine);
  }

  updateRegion(state: RegionGridState, colors: Float32Array): void {
    this.currentState = state;
    const W = state.width;
    const H = state.height;

    const existingCount =
      (this.terrainMesh?.geometry.getAttribute('position') as THREE.BufferAttribute | undefined)?.count ?? 0;

    if (!this.terrainMesh || existingCount !== W * H) {
      if (this.terrainMesh) {
        this.scene.remove(this.terrainMesh);
        this.terrainMesh.geometry.dispose();
        (this.terrainMesh.material as THREE.Material).dispose();
      }
      const geo = new THREE.PlaneGeometry(WORLD_SPAN, WORLD_SPAN, W - 1, H - 1);
      geo.rotateX(-Math.PI / 2);
      const colArr = new Float32Array(W * H * 3);
      geo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));

      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.86,
        metalness: 0.03,
      });
      this.terrainMesh = new THREE.Mesh(geo, mat);
      this.terrainMesh.renderOrder = 1;
      this.scene.add(this.terrainMesh);
    }

    this.updateDisplacement();
    this.updateVertexColors(colors);
    this.rebuildSkirt();
  }

  updateVertexColors(colors: Float32Array): void {
    if (!this.terrainMesh) return;
    const attr = this.terrainMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    (attr.array as Float32Array).set(colors);
    attr.needsUpdate = true;
  }

  private getHeightScale(): number {
    if (!this.currentState) return 1;
    // 1x = true real-world vertical-to-horizontal scale: WORLD_SPAN / (spanKm * 1000)
    return (WORLD_SPAN / (this.currentState.spanKm * 1000)) * this.exaggeration;
  }

  private updateDisplacement(): void {
    if (!this.terrainMesh || !this.currentState) return;
    const state = this.currentState;
    const posAttr = this.terrainMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const scale = this.getHeightScale();

    for (let i = 0; i < state.cellCount; i++) {
      const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
      pos[i * 3 + 1] = elev * scale;
    }
    posAttr.needsUpdate = true;
    this.terrainMesh.geometry.computeVertexNormals();
    this.terrainMesh.geometry.computeBoundingSphere();
  }

  private rebuildSkirt(): void {
    if (this.skirtMesh) {
      this.scene.remove(this.skirtMesh);
      this.skirtMesh.geometry.dispose();
      (this.skirtMesh.material as THREE.Material).dispose();
      this.skirtMesh = null;
    }
    if (!this.terrainMesh || !this.currentState) return;

    const W = this.currentState.width;
    const H = this.currentState.height;
    const posAttr = this.terrainMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;

    let minY = 0;
    for (let i = 0; i < this.currentState.cellCount; i++) {
      const y = pos[i * 3 + 1];
      if (y < minY) minY = y;
    }
    const baseY = minY - 0.06;

    const verts: number[] = [];
    const pushQuad = (aIdx: number, bIdx: number) => {
      const ax = pos[aIdx * 3], ay = pos[aIdx * 3 + 1], az = pos[aIdx * 3 + 2];
      const bx = pos[bIdx * 3], by = pos[bIdx * 3 + 1], bz = pos[bIdx * 3 + 2];
      verts.push(ax, ay, az, bx, by, bz, ax, baseY, az);
      verts.push(bx, by, bz, bx, baseY, bz, ax, baseY, az);
    };

    // North, South, West, East borders (step = 1 seals every perimeter vertex cleanly even at W=1024)
    for (let c = 0; c < W - 1; c++) {
      const nextC = c + 1;
      pushQuad(nextC, c); // North edge
      pushQuad((H - 1) * W + c, (H - 1) * W + nextC); // South edge
    }
    for (let r = 0; r < H - 1; r++) {
      const nextR = r + 1;
      pushQuad(r * W, nextR * W); // West edge
      pushQuad(nextR * W + (W - 1), r * W + (W - 1)); // East edge
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: '#1b2333',
      roughness: 0.92,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    this.skirtMesh = new THREE.Mesh(geo, mat);
    this.scene.add(this.skirtMesh);
  }

  private handleResize(): void {
    if (!this.container || !this.renderer) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  private pickCellFromEvent(event: PointerEvent): number | null {
    if (!this.renderer || !this.currentState) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const rw = Math.max(1, rect.width);
    const rh = Math.max(1, rect.height);
    this.pointerNdc.x = ((event.clientX - rect.left) / rw) * 2 - 1;
    this.pointerNdc.y = -((event.clientY - rect.top) / rh) * 2 + 1;

    // Fast O(W+H) heightfield raymarch against bedrock+sediment (instant even at 1024x1024 = 2M tris)
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const ray = this.raycaster.ray;
    const state = this.currentState;
    const W = state.width;
    const H = state.height;
    const scale = this.getHeightScale();
    const half = WORLD_SPAN * 0.5;
    const minY = (state.diagnostics?.minElevationM ?? -6000) * scale - 0.02;
    const maxY = (state.diagnostics?.maxElevationM ?? 9000) * scale + 0.02;

    const box = new THREE.Box3(
      new THREE.Vector3(-half, minY, -half),
      new THREE.Vector3(half, maxY, half),
    );
    const hitStart = new THREE.Vector3();
    if (!ray.intersectBox(box, hitStart)) return null;

    // Compute ray entry/exit t along the bounding box
    const ox = ray.origin.x, oy = ray.origin.y, oz = ray.origin.z;
    const dx = ray.direction.x, dy = ray.direction.y, dz = ray.direction.z;
    const tAxis = (o: number, d: number, lo: number, hi: number): [number, number] => {
      if (Math.abs(d) < 1e-8) return [o >= lo && o <= hi ? -Infinity : Infinity, Infinity];
      const t1 = (lo - o) / d;
      const t2 = (hi - o) / d;
      return t1 < t2 ? [t1, t2] : [t2, t1];
    };
    const [tx0, tx1] = tAxis(ox, dx, -half, half);
    const [ty0, ty1] = tAxis(oy, dy, minY, maxY);
    const [tz0, tz1] = tAxis(oz, dz, -half, half);
    const tEnter = Math.max(0, tx0, ty0, tz0);
    const tExit = Math.min(tx1, ty1, tz1);
    if (tExit < tEnter) return null;

    const sampleY = (x: number, z: number): number => {
      const col = Math.max(0, Math.min(W - 1, Math.round(((x + half) / WORLD_SPAN) * (W - 1))));
      const row = Math.max(0, Math.min(H - 1, Math.round(((z + half) / WORLD_SPAN) * (H - 1))));
      const idx = row * W + col;
      return (state.bedrockMeters[idx] + state.sedimentMeters[idx]) * scale;
    };

    const steps = Math.max(128, Math.min(512, Math.ceil((tExit - tEnter) / (WORLD_SPAN / W))));
    const dt = (tExit - tEnter) / steps;
    let prevT = tEnter;
    let prevDiff = oy + dy * prevT - sampleY(ox + dx * prevT, oz + dz * prevT);

    for (let s = 1; s <= steps; s++) {
      const curT = tEnter + dt * s;
      const cx = ox + dx * curT;
      const cy = oy + dy * curT;
      const cz = oz + dz * curT;
      const curDiff = cy - sampleY(cx, cz);
      if (curDiff <= 0 && prevDiff >= 0) {
        // Binary refine intersection to sub-cell accuracy
        let lo = prevT;
        let hi = curT;
        for (let b = 0; b < 6; b++) {
          const mid = (lo + hi) * 0.5;
          const mx = ox + dx * mid;
          const my = oy + dy * mid;
          const mz = oz + dz * mid;
          if (my - sampleY(mx, mz) > 0) lo = mid;
          else hi = mid;
        }
        const fx = ox + dx * hi;
        const fz = oz + dz * hi;
        const col = Math.max(0, Math.min(W - 1, Math.round(((fx + half) / WORLD_SPAN) * (W - 1))));
        const row = Math.max(0, Math.min(H - 1, Math.round(((fz + half) / WORLD_SPAN) * (H - 1))));
        return row * W + col;
      }
      prevT = curT;
      prevDiff = curDiff;
    }
    return null;
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.pickCallback || e.buttons !== 0) return;
    this.pickCallback(this.pickCellFromEvent(e), false);
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.pickCallback) return;
    const moved = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    if (moved < 5) {
      this.pickCallback(this.pickCellFromEvent(e), true);
    }
  };

  private animate = (): void => {
    if (!this.active) {
      this.animFrameId = 0;
      return;
    }
    this.animFrameId = requestAnimationFrame(this.animate);
    this.controls?.update();
    if (this.renderer) {
      this.renderer.render(this.scene, this.camera);
    }
  };

  dispose(): void {
    this.active = false;
    cancelAnimationFrame(this.animFrameId);
    this.animFrameId = 0;
    this.resizeObserver?.disconnect();
    this.clear();
    if (this.oceanMesh) {
      this.scene.remove(this.oceanMesh);
      this.oceanMesh.geometry.dispose();
      (this.oceanMesh.material as THREE.Material).dispose();
      this.oceanMesh = null;
    }
    if (this.renderer) {
      const dom = this.renderer.domElement;
      dom.removeEventListener('pointermove', this.onPointerMove);
      dom.removeEventListener('pointerdown', this.onPointerDown);
      dom.removeEventListener('pointerup', this.onPointerUp);
      this.renderer.dispose();
      dom.remove();
    }
    this.controls?.dispose();
  }
}
