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

  private currentState: RegionGridState | null = null;
  private exaggeration = 4;

  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private pointerDownPos = { x: 0, y: 0 };
  private pickCallback: RegionCellPickCallback | null = null;

  private animFrameId = 0;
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

    this.animate();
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
    }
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

    // North, South, West, East borders (stride 2 for lightweight skirt mesh)
    const step = W > 512 ? 2 : 1;
    for (let c = 0; c < W - step; c += step) {
      pushQuad(c + step, c); // North edge
      pushQuad((H - 1) * W + c, (H - 1) * W + c + step); // South edge
    }
    for (let r = 0; r < H - step; r += step) {
      pushQuad(r * W, (r + step) * W); // West edge
      pushQuad((r + step) * W + (W - 1), r * W + (W - 1)); // East edge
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
    if (!this.renderer || !this.terrainMesh || !this.currentState) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.terrainMesh, false);
    if (hits.length === 0) return null;

    const p = hits[0].point;
    const W = this.currentState.width;
    const H = this.currentState.height;
    const col = Math.max(0, Math.min(W - 1, Math.round(((p.x + WORLD_SPAN * 0.5) / WORLD_SPAN) * (W - 1))));
    const row = Math.max(0, Math.min(H - 1, Math.round(((p.z + WORLD_SPAN * 0.5) / WORLD_SPAN) * (H - 1))));
    return row * W + col;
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
    this.animFrameId = requestAnimationFrame(this.animate);
    this.controls?.update();
    if (this.renderer) {
      this.renderer.render(this.scene, this.camera);
    }
  };

  dispose(): void {
    cancelAnimationFrame(this.animFrameId);
    this.resizeObserver?.disconnect();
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
