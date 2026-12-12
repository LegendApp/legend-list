const f = (global as any).nativeFabricUIManager;
export const IsNewArchitecture = f !== undefined && f != null;
export const IsNative = true;
