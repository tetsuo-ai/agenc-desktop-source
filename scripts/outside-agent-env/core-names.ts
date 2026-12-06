// Core's provider variables, for generate.py.
import { PROVIDER_ENDPOINT_ENV_NAMES, PROVIDER_SECRET_ENV_NAMES } from "../../src/main/providerEnvOverrides.ts";
console.log([...PROVIDER_SECRET_ENV_NAMES, ...PROVIDER_ENDPOINT_ENV_NAMES].join(","));
