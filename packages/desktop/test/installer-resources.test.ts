import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyMediaWasmResources, verifyUiResourceTree } from "../scripts/verify-windows-installer.mjs";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "siteindex-installer-resources-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

it("packages a 512px RGBA icon and seven correctly framed Windows icon sizes outside the UI", async () => {
  const { build } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  expect(build.icon).toBe("build/icon.png");
  expect(build.win.icon).toBe("build/icon.ico");
  expect(build.nsis).toMatchObject({
    installerIcon: build.win.icon, uninstallerIcon: build.win.icon, installerHeaderIcon: build.win.icon,
  });
  expect(build.extraResources).toContainEqual({ from: "build-resources/icon.ico", to: "icon.ico" });
  function checkPng(bytes: Buffer, size: number) {
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20), bytes[24], bytes[25]]).toEqual([size, size, 8, 6]);
    expect(bytes.subarray(-8, -4).toString()).toBe("IEND");
  }
  checkPng(await readFile(new URL("../build/icon.png", import.meta.url)), 512);
  const ico = await readFile(new URL("../build/icon.ico", import.meta.url));
  expect(ico.subarray(0, 6).toString("hex")).toBe("000001000700");
  let offset = 6 + 16 * 7;
  for (const [index, size] of [16, 24, 32, 48, 64, 128, 256].entries()) {
    const entry = 6 + index * 16;
    expect([ico[entry] || 256, ico[entry + 1] || 256]).toEqual([size, size]);
    expect([ico.readUInt16LE(entry + 4), ico.readUInt16LE(entry + 6)]).toEqual([1, 32]);
    expect(ico.readUInt32LE(entry + 12)).toBe(offset);
    const length = ico.readUInt32LE(entry + 8);
    const frame = ico.subarray(offset, offset + length);
    if (size === 256) checkPng(frame, size);
    else {
      expect([frame.readUInt32LE(0), frame.readInt32LE(4), frame.readInt32LE(8)]).toEqual([40, size, size * 2]);
      expect([frame.readUInt16LE(12), frame.readUInt16LE(14)]).toEqual([1, 32]);
      expect(length).toBe(40 + size * (size * 4 + Math.ceil(size / 32) * 4));
      expect(frame[43]).toBe(0);
      expect(frame[40 + size * size * 4]! & 128).toBe(128);
    }
    offset += length;
  }
  expect(offset).toBe(ico.length);
});

describe("installed UI resources", () => {
  it("includes the UI copy in app.asar as a recovery path", async () => {
    const desktopPackage = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
      build: { files: string[] };
    };

    expect(desktopPackage.build.files).toContain("build-resources/ui/**/*");
  });

  it("declares Core media WASM packages as Desktop runtime dependencies and unpacks their WASM assets", async () => {
    const desktopPackage = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
      dependencies: Record<string, string>;
      build: { asarUnpack: string[] };
    };
    const corePackage = JSON.parse(await readFile(new URL("../../core/package.json", import.meta.url), "utf8")) as {
      dependencies: Record<string, string>;
    };

    for (const packageName of ["@jsquash/avif", "@jsquash/jpeg", "@jsquash/resize", "@jsquash/webp"]) {
      expect(desktopPackage.dependencies[packageName]).toBe(corePackage.dependencies[packageName]);
    }
    expect(desktopPackage.build.asarUnpack).toContain("node_modules/@jsquash/**/*.wasm");
  });

  it("requires and compiles all media WASM modules in the unpacked installer resources", async () => {
    const resources = await temporaryDirectory();
    const wasmPaths = [
      "@jsquash/avif/codec/dec/avif_dec.wasm",
      "@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm",
      "@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm",
      "@jsquash/webp/codec/dec/webp_dec.wasm",
    ];
    const minimalWasm = Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0]);
    for (const wasmPath of wasmPaths) {
      const filePath = join(resources, "app.asar.unpacked", "node_modules", ...wasmPath.split("/"));
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, minimalWasm);
    }

    await expect(verifyMediaWasmResources(resources)).resolves.toEqual({ mediaWasmModules: 4 });
  });

  it("fails installer verification when a media WASM module is missing", async () => {
    const resources = await temporaryDirectory();
    await expect(verifyMediaWasmResources(resources)).rejects.toThrow("missing a required media WASM");
  });

  it("accepts the index and every referenced local asset", async () => {
    const resources = await temporaryDirectory();
    const ui = join(resources, "ui");
    const expectedUi = join(resources, "expected-ui");
    await mkdir(join(ui, "assets"), { recursive: true });
    await mkdir(join(expectedUi, "assets"), { recursive: true });
    await writeFile(
      join(ui, "index.html"),
      '<script type="module" src="/assets/app.js"></script><link rel="stylesheet" href="./assets/app.css">',
    );
    await writeFile(join(ui, "assets", "app.js"), "console.log('fixture');");
    await writeFile(join(ui, "assets", "app.css"), "body { color: #111; }");
    await writeFile(
      join(expectedUi, "index.html"),
      '<script type="module" src="/assets/app.js"></script><link rel="stylesheet" href="./assets/app.css">',
    );
    await writeFile(join(expectedUi, "assets", "app.js"), "console.log('fixture');");
    await writeFile(join(expectedUi, "assets", "app.css"), "body { color: #111; }");

    await expect(verifyUiResourceTree(resources, expectedUi)).resolves.toEqual({
      referencedAssets: 2,
      assetFiles: 2,
      uiFiles: 3,
    });
  });

  it("fails when installed UI resources differ from the build output", async () => {
    const resources = await temporaryDirectory();
    const ui = join(resources, "ui");
    const expectedUi = join(resources, "expected-ui");
    await mkdir(join(ui, "assets"), { recursive: true });
    await mkdir(join(expectedUi, "assets"), { recursive: true });
    await writeFile(join(ui, "index.html"), '<script src="/assets/app.js"></script>');
    await writeFile(join(ui, "assets", "app.js"), "same");
    await writeFile(join(expectedUi, "index.html"), '<script src="/assets/app.js"></script>');
    await writeFile(join(expectedUi, "assets", "app.js"), "different");

    await expect(verifyUiResourceTree(resources, expectedUi)).rejects.toThrow("incomplete built UI file");
  });

  it("fails when the UI index or one of its assets is missing", async () => {
    const resources = await temporaryDirectory();
    await expect(verifyUiResourceTree(resources)).rejects.toThrow("resources/ui/index.html");

    const ui = join(resources, "ui");
    await mkdir(join(ui, "assets"), { recursive: true });
    await writeFile(join(ui, "index.html"), '<script type="module" src="/assets/missing.js"></script>');
    await expect(verifyUiResourceTree(resources)).rejects.toThrow("assets/missing.js");
  });

  it("rejects asset references that escape the UI resource directory", async () => {
    const resources = await temporaryDirectory();
    const ui = join(resources, "ui");
    await mkdir(join(ui, "assets"), { recursive: true });
    await writeFile(join(ui, "index.html"), '<script type="module" src="../outside.js"></script>');
    await writeFile(join(resources, "outside.js"), "console.log('outside');");

    await expect(verifyUiResourceTree(resources)).rejects.toThrow("outside resources/ui");
  });
});
