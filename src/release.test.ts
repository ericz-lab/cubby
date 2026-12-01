import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assignedPort } from "./cli";

// The package's declaration (space.release.yaml, spec 2) and the source deployment's (space.yaml, spec 1)
// describe the same app: they must not drift.
const root = path.join(import.meta.dir, "..");
const read = async (file: string) => Bun.YAML.parse(await Bun.file(path.join(root, file)).text()) as Record<string, unknown>;

test("space.release.yaml carries space.yaml's components", async () => {
  const source = await read("space.yaml");
  const release = await read("space.release.yaml");
  const { spec: _s, service, url: _u, deploy: _d, ...components } = source;
  const { spec, version, requires, offline, launch, build, ...releaseComponents } = release;
  expect(releaseComponents).toEqual(components);
  expect(spec).toBe(2);
  expect(version).toBe((await Bun.file(path.join(root, "package.json")).json()).version);
  expect(requires).toMatchObject({ spaceApi: 1 });
  expect(offline).toBeDefined();
  expect(launch).toMatchObject({ kind: "process", entry: "src/index.ts", health: (service as { health: string }).health });
  expect((build as { include: string[] }).include).toEqual(expect.arrayContaining(["src", "public", "skills", "icon.svg", "LICENSE"]));
});

test("space.release.yaml survives Bun's YAML round trip", async () => {
  const release = await read("space.release.yaml");
  expect(Bun.YAML.parse(Bun.YAML.stringify(release))).toEqual(release);
});

test("the CLI reads the port the service wrote, and ignores anything else", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "cubby-port-"));
  try {
    expect(assignedPort(ws)).toBeNull();
    fs.mkdirSync(path.join(ws, "data/cubby"), { recursive: true });
    fs.writeFileSync(path.join(ws, "data/cubby/service.port"), "43210\n");
    expect(assignedPort(ws)).toBe("43210");
    fs.writeFileSync(path.join(ws, "data/cubby/service.port"), "evil.example/");
    expect(assignedPort(ws)).toBeNull();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
