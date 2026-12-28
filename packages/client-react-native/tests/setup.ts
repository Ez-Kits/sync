import { beforeEach, vi } from "vite-plus/test";
import { appState, nativeModule, sent } from "./native.ts";

vi.stubGlobal("__DEV__", false);
vi.mock("react-native", () => ({
  AppState: appState,
  TurboModuleRegistry: { get: () => nativeModule },
}));

beforeEach(() => {
  sent.length = 0;
  appState.currentState = "active";
});
