// React Native's codegen reads this file, also in the published package.
import { type CodegenTypes, type TurboModule, TurboModuleRegistry } from "react-native";

/** Carries messages to the native engine and back, as JSON (see `messages.ts`). */
export interface Spec extends TurboModule {
  send(message: string): void;
  readonly onMessage: CodegenTypes.EventEmitter<string>;
}

export default TurboModuleRegistry.get<Spec>("EzSync");
