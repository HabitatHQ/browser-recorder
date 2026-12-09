import { installDebuggerPageRuntime } from "@/capture-core/debugger/engine/page";

export default defineUnlistedScript(() => {
  const win = window as Window & {
    __recorderCaptureConfig?: {
      fullSelectorPath?: boolean;
      console?: boolean;
      interactions?: boolean;
      performance?: boolean;
      network?: {
        exclusionPatterns?: string[];
        captureRequestBodies?: boolean;
        captureXhrFetchResponseBodies?: boolean;
        customRedactedHeaders?: string[];
      };
    };
  };
  installDebuggerPageRuntime({
    fullSelectorPath: win.__recorderCaptureConfig?.fullSelectorPath ?? true,
    console: win.__recorderCaptureConfig?.console,
    interactions: win.__recorderCaptureConfig?.interactions,
    performance: win.__recorderCaptureConfig?.performance ?? false,
    network: win.__recorderCaptureConfig?.network,
  });
});
