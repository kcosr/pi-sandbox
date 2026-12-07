import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  createManagedModelRuntimeFactory,
  validateManagedModelConfiguration,
} from "./model-runtime.js";

const models = {
  providers: {
    custom: {
      api: "openai-completions",
      baseUrl: "https://example.test",
      apiKey: "$KEY",
      headers: { "X-User": "$USER" },
      models: [{ id: "one" }],
    },
  },
};
afterEach(() => vi.restoreAllMocks());
describe("managed model runtime factory", () => {
  it.each([
    "modelsPath",
    "modelsConfig",
    "credentials",
    "authPolicy",
    "authContext",
    "modelsStore",
    "authPath",
  ])("rejects caller %s before constructing a runtime", async (name) => {
    const create = vi.spyOn(ModelRuntime, "create");
    const factory = createManagedModelRuntimeFactory({
      models,
      environment: {},
    });
    await expect(factory({ [name]: "override" })).rejects.toThrow(/override/);
    expect(create).not.toHaveBeenCalled();
  });
  it("captures object source and Pi environment across recreations", async () => {
    const environment = { KEY: "managed", USER: "managed-user" };
    const source = structuredClone(models);
    const fake = { getError: () => undefined, refresh: vi.fn(async () => {}) };
    const create = vi
      .spyOn(ModelRuntime, "create")
      .mockResolvedValue(fake as unknown as ModelRuntime);
    const factory = createManagedModelRuntimeFactory({
      models: source,
      environment,
    });
    environment.KEY = "changed";
    source.providers.custom.apiKey = "changed";
    await factory({ refreshOnCreate: false, readOnlyCredentials: true });
    await factory({ refreshOnCreate: false });
    const first = create.mock.calls[0]![0] as unknown as {
      modelsConfig: unknown;
      authPolicy: { environment: Record<string, string> };
      includeBuiltinCatalog: boolean;
    };
    expect(first.modelsConfig).toEqual(models);
    expect(first.authPolicy.environment).toEqual({ KEY: "managed", USER: "managed-user" });
    expect(first.includeBuiltinCatalog).toBe(false);
    expect(create.mock.calls[1]![0]).toMatchObject({
      modelsConfig: models,
      allowModelNetwork: false,
    });
  });
  it("static catalog validation does not consult personal state", async () => {
    const create = vi
      .spyOn(ModelRuntime, "create")
      .mockResolvedValue({ getError: () => "bad catalog" } as ModelRuntime);
    await expect(validateManagedModelConfiguration(models)).rejects.toThrow(/bad catalog/);
    expect(create.mock.calls[0]![0]).toMatchObject({
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
  });
  it.each([
    "anthropic-messages",
    "bedrock-converse-stream",
    "google-vertex",
    "google-generative-ai",
    "azure-openai-responses",
    "openai-codex-responses",
    "unknown",
  ])("rejects unsupported %s before runtime construction", async (api) => {
    const create = vi.spyOn(ModelRuntime, "create");
    for (const catalog of [
      { providers: { custom: { ...models.providers.custom, api } } },
      { providers: { custom: { ...models.providers.custom, models: [{ id: "one", api }] } } },
    ]) {
      expect(() => createManagedModelRuntimeFactory({ models: catalog, environment: {} })).toThrow(
        /requires openai-/,
      );
      await expect(validateManagedModelConfiguration(catalog)).rejects.toThrow(/requires openai-/);
    }
    expect(create).not.toHaveBeenCalled();
  });
  it("rejects OAuth and missing explicit connection details", async () => {
    for (const catalog of [
      { providers: { custom: { ...models.providers.custom, oauth: "radius" } } },
      { providers: { openai: { models: [{ id: "gpt-native" }] } } },
      { providers: { custom: { api: "openai-completions", models: [{ id: "one" }] } } },
    ]) {
      expect(() =>
        createManagedModelRuntimeFactory({ models: catalog, environment: {} }),
      ).toThrow();
      await expect(validateManagedModelConfiguration(catalog)).rejects.toThrow();
    }
  });
  it.each(["", "   ", "\t\n"])("rejects blank provider or model base URLs: %j", async (baseUrl) => {
    const create = vi.spyOn(ModelRuntime, "create");
    for (const provider of [
      { ...models.providers.custom, baseUrl },
      { ...models.providers.custom, models: [{ id: "one", baseUrl }] },
    ]) {
      const catalog = { providers: { custom: provider } };
      expect(() => createManagedModelRuntimeFactory({ models: catalog, environment: {} })).toThrow(
        /explicit model baseUrl/,
      );
      await expect(validateManagedModelConfiguration(catalog)).rejects.toThrow(
        /explicit model baseUrl/,
      );
    }
    expect(create).not.toHaveBeenCalled();
  });
  it.each(["openai-completions", "openai-responses"])(
    "accepts explicitly configured %s connections without personal credentials",
    async (api) => {
      const create = vi
        .spyOn(ModelRuntime, "create")
        .mockResolvedValue({ getError: () => undefined } as ModelRuntime);
      const catalog = { providers: { openai: { ...models.providers.custom, api } } };
      await validateManagedModelConfiguration(catalog);
      const factory = createManagedModelRuntimeFactory({
        models: catalog,
        environment: { KEY: "managed" },
      });
      await factory({ refreshOnCreate: false });
      for (const [options] of create.mock.calls) {
        expect(options).not.toHaveProperty("credentials");
        expect(options).not.toHaveProperty("authPath");
        expect(options).toMatchObject({ includeBuiltinCatalog: false });
        expect(options).not.toHaveProperty("authPolicy.personalProviders");
      }
    },
  );
});
