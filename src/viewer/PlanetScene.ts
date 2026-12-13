import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { regionPointToSphereNormal } from '../sim-core/region/regionProjection';
import type { GeodesicGrid, PlanetGridState } from '../sim-core/worldview/types';

export type CellPickCallback = (cellIndex: number | null, isClick: boolean) => void;

const PLANET_BASE_RADIUS = 1.0;

export class PlanetScene {
  private container: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(42, 1, 0.05, 100);
  private controls: OrbitControls | null = null;

  private planetMesh: THREE.Mesh | null = null;
  private oceanMesh: THREE.Mesh | null = null;
  private atmosphereMesh: THREE.Mesh | null = null;
  private extraGroup = new THREE.Group();
  private footprintLine: THREE.LineLoop | null = null;

  private currentGrid: GeodesicGrid | null = null;
  private currentState: PlanetGridState | null = null;
  private exaggeration = 10;

  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private pointerDownPos = { x: 0, y: 0 };
  private pickCallback: CellPickCallback | null = null;

  private animFrameId = 0;
  private resizeObserver: ResizeObserver | null = null;

  constructor() {
    this.scene.background = new THREE.Color('#060a14');
    this.camera.position.set(0, 0.7, 2.75);

    const sun = new THREE.DirectionalLight('#fff8eb', 2.0);
    sun.position.set(4.5, 2.5, 3.5);
    this.scene.add(sun);

    const backFill = new THREE.DirectionalLight('#6b8fc4', 0.72);
    backFill.position.set(-4.0, -1.5, -3.5);
    this.scene.add(backFill);

    const fill = new THREE.HemisphereLight('#9ac4f0', '#24344f', 0.88);
    this.scene.add(fill);

    // Semi-transparent specular ocean shell slightly inset by geodesic sagitta so low coastal plains never clip
    const oceanGeo = new THREE.SphereGeometry(PLANET_BASE_RADIUS - 0.0008, 96, 64);
    const oceanMat = new THREE.MeshPhysicalMaterial({
      color: '#114b7a',
      roughness: 0.22,
      metalness: 0.08,
      clearcoat: 0.6,
      clearcoatRoughness: 0.18,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    });
    this.oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
    this.oceanMesh.renderOrder = 2;
    this.scene.add(this.oceanMesh);

    // Subtle atmospheric Fresnel halo
    const atmoGeo = new THREE.SphereGeometry(PLANET_BASE_RADIUS * 1.045, 64, 48);
    const atmoMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color('#4fa3ff') },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vNormal = normalize(normalMatrix * normal);
          vViewPos = -mvPos.xyz;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          float fresnel = pow(clamp(1.0 + dot(normalize(vNormal), normalize(vViewPos)), 0.0, 1.0), 3.2);
          gl_FragColor = vec4(uColor, fresnel * 0.55);
        }
      `,
    });
    this.atmosphereMesh = new THREE.Mesh(atmoGeo, atmoMat);
    this.atmosphereMesh.renderOrder = 3;
    this.scene.add(this.atmosphereMesh);

    this.scene.add(this.extraGroup);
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
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 1.22;
    this.controls.maxDistance = 6.0;
    this.controls.rotateSpeed = 0.7;

    this.handleResize();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    const dom = this.renderer.domElement;
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('pointerdown', this.onPointerDown);
    dom.addEventListener('pointerup', this.onPointerUp);

    this.animate();
  }

  onCellPick(cb: CellPickCallback): void {
    this.pickCallback = cb;
  }

  setOceanVisible(visible: boolean): void {
    if (this.oceanMesh) {
      this.oceanMesh.visible = visible;
    }
  }

  setSelectionFootprint(
    centerLat: number | null,
    centerLon: number | null,
    spanKm = 512,
    radiusKm = 6371,
  ): void {
    if (this.footprintLine) {
      this.scene.remove(this.footprintLine);
      this.footprintLine.geometry.dispose();
      (this.footprintLine.material as THREE.Material).dispose();
      this.footprintLine = null;
    }
    if (centerLat === null || centerLon === null) return;

    const half = spanKm * 0.5;
    const segs = 12;
    const pts: number[] = [];
    // Lift slightly above displaced mountains so the footprint box is clearly visible on the globe
    const liftR = PLANET_BASE_RADIUS + (9000 * this.exaggeration) / (radiusKm * 1000) * 0.65 + 0.012;

    const pushEdge = (x0: number, y0: number, x1: number, y1: number) => {
      for (let s = 0; s < segs; s++) {
        const t = s / segs;
        const [nx, ny, nz] = regionPointToSphereNormal(
          centerLat,
          centerLon,
          x0 + (x1 - x0) * t,
          y0 + (y1 - y0) * t,
          radiusKm,
        );
        pts.push(nx * liftR, ny * liftR, nz * liftR);
      }
    };
    pushEdge(-half, half, half, half);
    pushEdge(half, half, half, -half);
    pushEdge(half, -half, -half, -half);
    pushEdge(-half, -half, -half, half);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const mat = new THREE.LineBasicMaterial({ color: '#38bdf8', transparent: true, opacity: 0.95 });
    this.footprintLine = new THREE.LineLoop(geo, mat);
    this.footprintLine.renderOrder = 5;
    this.scene.add(this.footprintLine);
  }

  setExtraObjects(objects: THREE.Object3D[]): void {
    while (this.extraGroup.children.length > 0) {
      const child = this.extraGroup.children[0];
      this.extraGroup.remove(child);
      child.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
    }
    for (const obj of objects) {
      this.extraGroup.add(obj);
    }
  }

  getExaggeration(): number {
    return this.exaggeration;
  }

  setExaggeration(factor: number): void {
    this.exaggeration = Math.max(1, Math.min(30, factor));
    if (this.currentGrid && this.currentState && this.planetMesh) {
      this.updateDisplacement();
    }
  }

  updatePlanet(grid: GeodesicGrid, state: PlanetGridState, colors?: Float32Array): void {
    this.currentGrid = grid;
    this.currentState = state;

    const needsRebuild =
      !this.planetMesh ||
      (this.planetMesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined)?.count !==
        grid.cellCount;

    if (needsRebuild) {
      if (this.planetMesh) {
        this.scene.remove(this.planetMesh);
        this.planetMesh.geometry.dispose();
        (this.planetMesh.material as THREE.Material).dispose();
      }
      const geometry = new THREE.BufferGeometry();
      const positions = new Float32Array(grid.cellCount * 3);
      const colArray = new Float32Array(grid.cellCount * 3);
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(colArray, 3));
      geometry.setIndex(new THREE.BufferAttribute(grid.triangles, 1));

      const material = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.85,
        metalness: 0.04,
        flatShading: false,
      });
      this.planetMesh = new THREE.Mesh(geometry, material);
      this.planetMesh.renderOrder = 1;
      this.scene.add(this.planetMesh);
    }

    this.updateDisplacement();

    if (colors && this.planetMesh) {
      this.updateVertexColors(colors);
    } else if (this.planetMesh) {
      const defaultCols = new Float32Array(grid.cellCount * 3);
      for (let i = 0; i < grid.cellCount; i++) {
        const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
        const isLand = elev > 0;
        defaultCols[i * 3] = isLand ? 0.35 : 0.08;
        defaultCols[i * 3 + 1] = isLand ? 0.52 : 0.22;
        defaultCols[i * 3 + 2] = isLand ? 0.34 : 0.44;
      }
      this.updateVertexColors(defaultCols);
    }
  }

  updateVertexColors(colors: Float32Array): void {
    if (!this.planetMesh) return;
    const attr = this.planetMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    (attr.array as Float32Array).set(colors);
    attr.needsUpdate = true;
  }

  private updateDisplacement(): void {
    if (!this.planetMesh || !this.currentGrid || !this.currentState) return;
    const grid = this.currentGrid;
    const state = this.currentState;
    const posAttr = this.planetMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const pos = posAttr.array as Float32Array;

    // 1x = real ratio (elevKm / radiusKm), exaggerated by factor
    const scale = this.exaggeration / (grid.radiusKm * 1000);
    for (let i = 0; i < grid.cellCount; i++) {
      const elev = state.bedrockMeters[i] + state.sedimentMeters[i];
      const r = PLANET_BASE_RADIUS + elev * scale;
      pos[i * 3] = grid.nx[i] * r;
      pos[i * 3 + 1] = grid.ny[i] * r;
      pos[i * 3 + 2] = grid.nz[i] * r;
    }
    posAttr.needsUpdate = true;
    this.planetMesh.geometry.computeVertexNormals();
    this.planetMesh.geometry.computeBoundingSphere();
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
    if (!this.renderer || !this.planetMesh || !this.currentGrid) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.planetMesh, false);
    if (hits.length === 0 || !hits[0].face) return null;

    const hit = hits[0];
    const face = hit.face;
    if (!face) return null;
    const p = hit.point;
    const posAttr = this.planetMesh.geometry.getAttribute('position') as THREE.BufferAttribute;

    const candidates = [face.a, face.b, face.c];
    let bestIdx = face.a;
    let bestDistSq = Infinity;
    for (const idx of candidates) {
      const dx = posAttr.getX(idx) - p.x;
      const dy = posAttr.getY(idx) - p.y;
      const dz = posAttr.getZ(idx) - p.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = idx;
      }
    }
    return bestIdx;
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.pickCallback || e.buttons !== 0) return;
    const cell = this.pickCellFromEvent(e);
    this.pickCallback(cell, false);
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.pickCallback) return;
    const moved = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    if (moved < 5) {
      const cell = this.pickCellFromEvent(e);
      this.pickCallback(cell, true);
    }
  };

  private active = true;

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
