import product from "../package.json" with { type: "json" };
import pi from "../pi-source.lock.json" with { type: "json" };

declare const PI_SANDBOX_DISPLAY_VERSION: string;

/** The bundler embeds identity; direct source execution is always marked development. */
export const IS_COMPILED_BUILD = typeof PI_SANDBOX_DISPLAY_VERSION !== "undefined";
export const PRODUCT_VERSION = product.version;
export const DISPLAY_VERSION = IS_COMPILED_BUILD
  ? PI_SANDBOX_DISPLAY_VERSION
  : `${pi.version}+ps.${product.version}.dev.source`;
