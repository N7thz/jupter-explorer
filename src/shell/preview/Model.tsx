import {
  AmbientLight, Box3, BufferGeometry, Color, DirectionalLight, Group, type Material, Mesh, MeshStandardMaterial,
  type Object3D, PerspectiveCamera, Scene, Vector3, WebGLRenderer,
} from "three";
import { useEffect, useRef } from "react";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { assetUrl } from "../../api/preview";
import "./model.css";
import { gltfFiles } from "./parse";

type Props = { url: string; path: string; ext: string; onMeta: (dims: string) => void; onError: (message: string) => void };

/** Carrega só o loader do formato, para não puxar todos juntos. */
async function parse(ext: string, buf: ArrayBuffer, path: string): Promise<Object3D> {
  switch (ext) {
    case "glb": case "gltf": {
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      const loader = new GLTFLoader();
      if (ext === "gltf") {
        // .bin e texturas ao lado: libera cada um no asset protocol e troca o caminho relativo pela URL dele
        const urls = new Map<string, string>();
        await Promise.all([...gltfFiles(JSON.parse(new TextDecoder().decode(buf)), path)]
          .map(async ([uri, file]) => urls.set(uri, await assetUrl(file).catch(() => uri))));
        loader.manager.setURLModifier((u) => urls.get(u) ?? u);
      }
      return (await loader.parseAsync(buf, "")).scene;
    }
    case "obj": {
      const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
      return new OBJLoader().parse(new TextDecoder().decode(buf));
    }
    case "fbx": {
      const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
      return new FBXLoader().parse(buf, "");
    }
    case "3mf": {
      const { ThreeMFLoader } = await import("three/examples/jsm/loaders/3MFLoader.js");
      return new ThreeMFLoader().parse(buf);
    }
    default: { // stl, ply: só geometria, ganha material com a cor do tipo 3D
      const geo: BufferGeometry = ext === "stl"
        ? new (await import("three/examples/jsm/loaders/STLLoader.js")).STLLoader().parse(buf)
        : new (await import("three/examples/jsm/loaders/PLYLoader.js")).PLYLoader().parse(buf);
      geo.computeVertexNormals();
      const color = getComputedStyle(document.documentElement).getPropertyValue("--type-3d").trim() || "#E0884A";
      const mat = new MeshStandardMaterial({ color: new Color(color), roughness: 0.6, metalness: 0.1, vertexColors: geo.hasAttribute("color") });
      return new Mesh(geo, mat);
    }
  }
}

function disposeAll(root: Object3D) {
  root.traverse((o) => {
    const m = o as Mesh;
    m.geometry?.dispose();
    for (const mat of ([] as Material[]).concat(m.material ?? [])) {
      for (const v of Object.values(mat)) (v as { isTexture?: boolean; dispose?: () => void } | null)?.isTexture && (v as { dispose: () => void }).dispose();
      mat.dispose();
    }
  });
}

export default function Model({ url, path, ext, onMeta, onError }: Props) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current!;
    let alive = true;
    let cleanup = () => {};

    (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      const model = await parse(ext, buf, path);
      if (!alive) return disposeAll(model);

      let tris = 0;
      model.traverse((o) => {
        const g = (o as Mesh).geometry as BufferGeometry | undefined;
        if (g) tris += (g.index?.count ?? g.getAttribute("position")?.count ?? 0) / 3;
      });
      onMeta(`${Math.round(tris).toLocaleString("pt-BR")} triângulos`);

      // centraliza no zero e enquadra pela caixa delimitadora
      const box = new Box3().setFromObject(model);
      const size = box.getSize(new Vector3());
      const radius = Math.max(size.x, size.y, size.z) / 2 || 1;
      const pivot = new Group();
      model.position.sub(box.getCenter(new Vector3()));
      pivot.add(model);

      const scene = new Scene();
      scene.add(pivot, new AmbientLight(0xffffff, 1.2));
      const sun = new DirectionalLight(0xffffff, 2.5);
      sun.position.set(1, 2, 3);
      scene.add(sun);

      const camera = new PerspectiveCamera(45, 1, radius / 100, radius * 100);
      camera.position.set(0, radius * 0.6, radius * 2.8);

      const renderer = new WebGLRenderer({ alpha: true, antialias: true });
      renderer.setPixelRatio(devicePixelRatio);
      renderer.domElement.className = "pv-model";
      renderer.domElement.setAttribute("aria-label", "Modelo 3D: arraste para girar");
      el.append(renderer.domElement);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.autoRotate = !matchMedia("(prefers-reduced-motion: reduce)").matches;
      controls.autoRotateSpeed = 1.5;

      const fit = () => {
        const w = el.clientWidth, h = el.clientHeight;
        if (!w || !h) return;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      const ro = new ResizeObserver(fit);
      ro.observe(el);
      fit();
      renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });

      cleanup = () => {
        ro.disconnect();
        renderer.setAnimationLoop(null);
        controls.dispose();
        disposeAll(model);
        renderer.dispose();
        renderer.forceContextLoss(); // devolve o contexto WebGL já, o Preview remonta a cada arquivo
        renderer.domElement.remove();
      };
    })().catch((e) => alive && onError(
      ext === "gltf" ? "Não deu para abrir o .gltf: falta algum arquivo que ele usa (.bin, texturas) ou ele fica fora da pasta do modelo."
        : `Não deu para abrir o modelo: ${e instanceof Error ? e.message : e}`,
    ));

    return () => { alive = false; cleanup(); };
  }, []);

  return <div ref={host} className="pv-model" />;
}
