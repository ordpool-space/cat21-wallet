import {
  BITFLOW_API_HOST,
  BITFLOW_API_KEY,
  BITFLOW_KEEPER_API_HOST,
  BITFLOW_KEEPER_API_KEY,
  BITFLOW_PROVIDER_ADDRESS,
  BITFLOW_READONLY_CALL_API_HOST,
  BITFLOW_READONLY_CALL_API_KEY,
  WALLET_ENVIRONMENT,
} from '@shared/environment';

/**
 * The environment the services container is built with, in the popup
 * (`init-app-services.ts`) and in the service worker
 * (`background/cat21/init-background-services.ts`): one definition, so both
 * contexts run the services the same way.
 */
export function servicesEnvironment() {
  return {
    environment: WALLET_ENVIRONMENT,
    bitflow: {
      bitflowApiHost: BITFLOW_API_HOST,
      bitflowApiKey: BITFLOW_API_KEY,
      bitflowProviderAddress: BITFLOW_PROVIDER_ADDRESS,
      readonlyCallApiHost: BITFLOW_READONLY_CALL_API_HOST,
      readonlyCallApiKey: BITFLOW_READONLY_CALL_API_KEY,
      keeperApiKey: BITFLOW_KEEPER_API_KEY,
      keeperApiHost: BITFLOW_KEEPER_API_HOST,
    },
  };
}
