// Colour-space conformance over every export format the build registers.
//
// The engine holds colours linear and converts only where a format is read or
// written (taucad/assimp `<assimp/ColorSpace.h>`). This suite authors two known
// sRGB colours in a glTF, exports to every format, reads the colour each file
// stores, and imports each file back. Every export format must be classified
// below: an exporter added without a decision fails `classifies every export
// format`, so a format cannot ship without its colour encoding being checked.
// The same suite runs on both backends (`tests/backend.mjs`).
import { inflateRawSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { assimpCapabilities } from '../src/index.ts';
import { backend, createTestAssimp } from './backend.mjs';

// Tau green and mid grey, the colours the original defect turned into #005033 and #373737.
const AUTHORED = ['#00987C', '#808080'];

const srgbToLinear = (c) => (c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linearToSrgb = (c) => (c <= 0.003_130_8 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const byte = (c) => Math.round(Math.min(1, Math.max(0, c)) * 255);
const hexOf = (rgb) => `#${rgb.map((c) => byte(c).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
const rgbOf = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
const linearOf = (hex) => rgbOf(hex).map(srgbToLinear);
const fromLinear = (rgb) => hexOf(rgb.map(linearToSrgb));
const fromSrgb = (rgb) => hexOf(rgb);
const unique = (hexes) => [...new Set(hexes)].sort((a, b) => a.localeCompare(b));
const text = (bytes) => new TextDecoder().decode(bytes);
const numbers = (string) =>
  string
    .trim()
    .split(/[\s,]+/u)
    .map(Number);

/**
 * A binary glTF of one closed tetrahedron per colour, each with its own material, or one
 * vertex-coloured tetrahedron. Closed solids, so the manifold 3MF exporter accepts them.
 */
const authorGlb = ({ vertexColors }) => {
  const meshes = vertexColors ? [AUTHORED] : AUTHORED.map((hex) => [hex]);
  const chunks = [];
  const bufferViews = [];
  const accessors = [];
  let offset = 0;
  const addView = (array, target) => {
    const bytes = new Uint8Array(array.buffer.slice(0));
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength, target });
    chunks.push(bytes);
    offset += bytes.byteLength;
    return bufferViews.length - 1;
  };
  const gltfMeshes = meshes.map((colors, index) => {
    const x = index * 2;
    const positions = new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0, x, 0, 1]);
    accessors.push({
      bufferView: addView(positions, 34_962),
      componentType: 5126,
      count: 4,
      type: 'VEC3',
      min: [x, 0, 0],
      max: [x + 1, 1, 1],
    });
    const attributes = { POSITION: accessors.length - 1 };
    if (vertexColors) {
      const rgba = [colors[0], colors[1], colors[0], colors[1]].flatMap((hex) => [...linearOf(hex), 1]);
      accessors.push({
        bufferView: addView(new Float32Array(rgba), 34_962),
        componentType: 5126,
        count: 4,
        type: 'VEC4',
      });
      attributes.COLOR_0 = accessors.length - 1;
    }
    // Outward-facing (counter-clockwise) triangles of the tetrahedron.
    const indices = new Uint16Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]);
    accessors.push({
      bufferView: addView(indices, 34_963),
      componentType: 5123,
      count: indices.length,
      type: 'SCALAR',
    });
    return {
      name: `Mesh${index}`,
      primitives: [{ attributes, indices: accessors.length - 1, material: index }],
    };
  });
  const materials = meshes.map((colors) => ({
    name: `Authored${colors[0].slice(1)}`,
    pbrMetallicRoughness: {
      baseColorFactor: vertexColors ? [1, 1, 1, 1] : [...linearOf(colors[0]), 1],
      metallicFactor: 0,
      roughnessFactor: 1,
    },
  }));
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: gltfMeshes.map((_, index) => index) }],
    nodes: gltfMeshes.map((_, index) => ({ mesh: index })),
    meshes: gltfMeshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: offset }],
  };
  const pad = (bytes, fill) => {
    const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4).fill(fill);
    padded.set(bytes);
    return padded;
  };
  const jsonBytes = pad(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const bin = pad(Buffer.concat(chunks), 0);
  const glb = new Uint8Array(12 + 8 + jsonBytes.length + 8 + bin.length);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46_54_6c_67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, glb.length, true);
  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4e_4f_53_4a, true);
  glb.set(jsonBytes, 20);
  view.setUint32(20 + jsonBytes.length, bin.length, true);
  view.setUint32(24 + jsonBytes.length, 0x00_4e_49_42, true);
  glb.set(bin, 28 + jsonBytes.length);
  return { name: vertexColors ? 'vertex-colors.glb' : 'materials.glb', bytes: glb };
};

/** Read one entry out of a ZIP of local file entries (3MF, USDZ). */
const zipEntry = (zip, suffix) => {
  const buffer = Buffer.from(zip);
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04_03_4b_50) {
    const compression = buffer.readUInt16LE(offset + 8);
    const size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const start = offset + 30 + nameLength + buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('utf8', offset + 30, offset + 30 + nameLength);
    const data = buffer.subarray(start, start + size);
    if (name.endsWith(suffix)) return compression === 8 ? inflateRawSync(data) : data;
    offset = start + size;
  }
  throw new Error(`${suffix} not found in the archive`);
};

const primary = (files, extension) => files.find(({ name }) => name.endsWith(`.${extension}`)) ?? files[0];
const gltfDocument = (files) => {
  const file = files.find(({ name }) => name.endsWith('.gltf') || name.endsWith('.glb'));
  if (file.name.endsWith('.gltf')) return JSON.parse(text(file.bytes));
  const view = new DataView(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
  return JSON.parse(text(file.bytes.subarray(20, 20 + view.getUint32(12, true))));
};
/** The base colour of every glTF material that has one (the exporter also writes an untextured default). */
const gltfBaseColors = (document) =>
  document.materials
    .map(({ pbrMetallicRoughness: p }) => p?.baseColorFactor)
    .filter(Boolean)
    .map((factor) => fromLinear(factor.slice(0, 3)));
const assjsonColors = (files) => {
  const scene = JSON.parse(text(primary(files, 'json').bytes));
  return scene.materials.flatMap(({ properties }) =>
    properties.filter(({ key }) => key === '$clr.diffuse').map(({ value }) => fromLinear(value.slice(0, 3))),
  );
};

/**
 * How each export format stores material colour. `read` returns the sRGB hex of every material
 * colour the file holds, decoded by the file's own convention; `vertex: true` means the format
 * carries vertex colours instead; `none` means the format has no colour at all.
 */
const FORMATS = {
  '3mf': {
    read: (files) =>
      [
        ...text(zipEntry(primary(files, '3mf').bytes, '3D/3dmodel.model')).matchAll(
          /displaycolor="(#[\dA-F]{6})/giu,
        ),
      ].map(([, hex]) => hex.toUpperCase()),
  },
  assjson: { read: assjsonColors },
  dae: {
    read: (files) =>
      [...text(primary(files, 'dae').bytes).matchAll(/<color sid="diffuse">([^<]+)</gu)].map(([, value]) =>
        fromSrgb(numbers(value).slice(0, 3)),
      ),
  },
  fbx: {
    options: { binary: false },
    read: (files) =>
      [...text(primary(files, 'fbx').bytes).matchAll(/P: "DiffuseColor", "Color", "", "A",([^\n]+)/gu)].map(
        ([, value]) => fromSrgb(numbers(value)),
      ),
  },
  glb: { read: (files) => gltfBaseColors(gltfDocument(files)) },
  gltf: { read: (files) => gltfBaseColors(gltfDocument(files)) },
  obj: {
    read: (files) =>
      [...text(primary(files, 'mtl').bytes).matchAll(/^Kd ([^\n]+)$/gmu)].map(([, value]) =>
        fromSrgb(numbers(value)),
      ),
  },
  ply: { vertex: true, options: { binary: false } },
  step: {
    read: (files) =>
      [...text(primary(files, 'step').bytes).matchAll(/COLOUR_RGB\('',([^)]+)\)/gu)].map(([, value]) =>
        fromSrgb(numbers(value)),
      ),
  },
  stl: { none: true },
  usda: {
    read: (files) =>
      [...text(primary(files, 'usda').bytes).matchAll(/color3f inputs:diffuseColor = \(([^)]+)\)/gu)].map(
        ([, value]) => fromLinear(numbers(value)),
      ),
  },
  usdc: { binary: true },
  usdz: { binary: true },
};

/** The `red green blue` of every vertex of an ASCII PLY, as sRGB hex, located through its header. */
const asciiPlyVertexColors = (ply) => {
  const lines = ply.split('\n');
  const end = lines.indexOf('end_header');
  let count = 0;
  const properties = [];
  let inVertex = false;
  for (const line of lines.slice(0, end)) {
    const words = line.trim().split(/\s+/u);
    if (words[0] === 'element') {
      inVertex = words[1] === 'vertex';
      if (inVertex) count = Number(words[2]);
    } else if (words[0] === 'property' && inVertex) {
      properties.push(words.at(-1));
    }
  }
  const [r, g, b] = ['red', 'green', 'blue'].map((name) => properties.indexOf(name));
  expect([r, g, b]).not.toContain(-1);
  return lines.slice(end + 1, end + 1 + count).map((line) => {
    const values = numbers(line);
    return fromSrgb([values[r], values[g], values[b]].map((v) => v / 255));
  });
};

/** The material colours of an imported file, as sRGB hex, read through a glTF export. */
const importedMaterialColors = async (assimp, files) => {
  const { files: gltf } = await assimp.convert(files, { to: 'gltf' });
  return gltfBaseColors(gltfDocument(gltf));
};

/** The vertex colours of an imported file, as sRGB hex, read through the assjson dump of the linear scene. */
const importedVertexColors = async (assimp, files) => {
  const { files: dump } = await assimp.convert(files, { to: 'assjson' });
  const scene = JSON.parse(text(primary(dump, 'json').bytes));
  return scene.meshes.flatMap(({ colors = [] }) =>
    colors.flatMap((set) => {
      const hexes = [];
      for (let index = 0; index < set.length; index += 4) hexes.push(fromLinear(set.slice(index, index + 3)));
      return hexes;
    }),
  );
};

let assimp;
beforeAll(async () => {
  assimp = await createTestAssimp();
});
afterAll(() => assimp?.dispose?.());

it('classifies every export format', () => {
  expect(Object.keys(assimpCapabilities.export).sort()).toEqual(Object.keys(FORMATS).sort());
});

it('round-trips every 8-bit sRGB value through the reference transfer functions', () => {
  for (let value = 0; value < 256; value += 1) {
    expect(byte(linearToSrgb(srgbToLinear(value / 255)))).toBe(value);
  }
});

describe(`material colours (${backend})`, () => {
  const source = authorGlb({ vertexColors: false });
  for (const [format, spec] of Object.entries(FORMATS)) {
    if (spec.none || spec.vertex) continue;

    if (spec.read) {
      it(`${format} writes the authored colours in its own encoding`, async () => {
        const { files } = await assimp.convert([source], { to: format, exportOptions: spec.options ?? {} });
        expect(unique(spec.read(files))).toEqual(expect.arrayContaining(AUTHORED));
      });
    }

    if (Object.hasOwn(assimpCapabilities.import, format)) {
      it(`${format} imports back to the authored colours`, async () => {
        const { files } = await assimp.convert([source], { to: format, exportOptions: spec.options ?? {} });
        expect(unique(await importedMaterialColors(assimp, files))).toEqual(expect.arrayContaining(AUTHORED));
      });
    }
  }
});

describe(`vertex colours (${backend})`, () => {
  const source = authorGlb({ vertexColors: true });
  for (const [format, spec] of Object.entries(FORMATS)) {
    if (!spec.vertex) continue;
    it(`${format} writes and re-imports the authored vertex colours`, async () => {
      const { files } = await assimp.convert([source], { to: format, exportOptions: spec.options ?? {} });
      const written = asciiPlyVertexColors(text(primary(files, format).bytes));
      expect(unique(written)).toEqual(AUTHORED);
      expect(unique(await importedVertexColors(assimp, files))).toEqual(AUTHORED);
    });
  }
});
