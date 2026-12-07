import { InMemoryModelsStore } from "@earendil-works/pi-ai";
import { ModelRuntime, type CreateModelRuntimeOptions } from "@earendil-works/pi-coding-agent";

export interface ManagedModelSnapshot {
  readonly models: Readonly<Record<string, unknown>>;
  readonly environment: Readonly<Record<string, string>>;
}

export interface ManagedModelRuntimeOptions extends CreateModelRuntimeOptions {
  readonly modelsConfig: Readonly<Record<string, unknown>>;
  readonly includeBuiltinCatalog: false;
  readonly authPolicy: {
    readonly environment: Readonly<Record<string, string>>;
  };
  readonly readOnlyCredentials?: boolean;
}

export type ManagedModelRuntimeFactory = (
  options?: CreateModelRuntimeOptions & { readonly readOnlyCredentials?: boolean },
) => Promise<ModelRuntime>;

const FACTORY_OPTION_NAMES = new Set([
  "signal",
  "refreshOnCreate",
  "readOnlyCredentials",
  "allowModelNetwork",
]);

function assertFactoryOptions(options: Record<string, unknown>): void {
  for (const name of Object.keys(options)) {
    if (!FACTORY_OPTION_NAMES.has(name))
      throw new Error(`Managed model runtime does not permit the ${name} override`);
  }
  if (options.allowModelNetwork !== undefined && options.allowModelNetwork !== false)
    throw new Error("Managed model runtime does not permit network catalog discovery");
}

const MANAGED_MODEL_APIS = new Set(["openai-completions", "openai-responses"]);

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Managed catalogs define complete custom connections; native provider integrations are not admitted. */
function assertManagedModelCatalog(models: Readonly<Record<string, unknown>>): void {
  if (!object(models.providers)) throw new Error("Managed models require a providers object");
  for (const [id, provider] of Object.entries(models.providers)) {
    if (!object(provider)) throw new Error(`Invalid managed model provider: ${id}`);
    if (Object.hasOwn(provider, "oauth"))
      throw new Error(`Managed provider ${id} does not support OAuth or personal model login`);
    const checkApi = (api: unknown) => {
      if (typeof api !== "string" || !MANAGED_MODEL_APIS.has(api))
        throw new Error(`Managed provider ${id} requires openai-completions or openai-responses`);
    };
    if (provider.api !== undefined) checkApi(provider.api);
    if (provider.models !== undefined) {
      if (!Array.isArray(provider.models))
        throw new Error(`Invalid managed models for provider ${id}`);
      for (const model of provider.models) {
        if (!object(model)) throw new Error(`Invalid managed model for provider ${id}`);
        checkApi(model.api ?? provider.api);
        if (
          typeof (model.baseUrl ?? provider.baseUrl) !== "string" ||
          !(model.baseUrl ?? provider.baseUrl)
        )
          throw new Error(`Managed provider ${id} requires an explicit model baseUrl`);
      }
    }
  }
}

/** Static catalog/admission checks: no personal storage, interpolation, hardware or network. */
export async function validateManagedModelConfiguration(
  models: Readonly<Record<string, unknown>>,
): Promise<void> {
  assertManagedModelCatalog(models);
  const options: ManagedModelRuntimeOptions = {
    modelsConfig: models,
    modelsStore: new InMemoryModelsStore(),
    includeBuiltinCatalog: false,
    allowModelNetwork: false,
    refreshOnCreate: false,
    authPolicy: { environment: {} },
  };
  const runtime = await ModelRuntime.create(options);
  const error = runtime.getError();
  if (error !== undefined) throw new Error(error);
}

/** Every recreation receives the same object source and captured authentication authority. */
export function createManagedModelRuntimeFactory(
  snapshot: ManagedModelSnapshot,
): ManagedModelRuntimeFactory {
  const models = structuredClone(snapshot.models);
  const environment = Object.freeze({ ...snapshot.environment });
  assertManagedModelCatalog(models);
  return async (options = {}) => {
    assertFactoryOptions(options as Record<string, unknown>);
    const managedOptions: ManagedModelRuntimeOptions = {
      modelsConfig: models,
      modelsStore: new InMemoryModelsStore(),
      includeBuiltinCatalog: false,
      allowModelNetwork: false,
      refreshOnCreate: false,
      authPolicy: { environment },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    };
    const runtime = await ModelRuntime.create(managedOptions);
    const error = runtime.getError();
    if (error !== undefined) throw new Error(error);
    if (options.refreshOnCreate !== false) {
      await runtime.refresh({
        allowNetwork: false,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    }
    return runtime;
  };
}
