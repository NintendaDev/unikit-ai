import { ENGINE_REGISTRY_MESSAGES } from './constants-engine-files.js';

export interface EngineConfig {
  id: string;
  displayName: string;
  codeLanguage: string;
  memoryDir: string;
  bridgesDir: string;
  /**
   * Id of the engine whose skill engine files this engine inherits, path by path
   * (`engines/<parent>/P`), when it has no file of its own. Files only — never the
   * `unikit:engines` blocks, which match the exact id.
   */
  parent?: string;
}

const ENGINE_REGISTRY: Record<string, EngineConfig> = {
  unity: {
    id: 'unity',
    displayName: 'Unity',
    codeLanguage: 'C#',
    memoryDir: 'unity',
    bridgesDir: 'unity',
  },
  godot: {
    id: 'godot',
    displayName: 'Godot 4',
    codeLanguage: 'GDScript',
    memoryDir: 'godot',
    bridgesDir: 'godot',
  },
  'godot-net': {
    id: 'godot-net',
    displayName: 'Godot 4 .NET',
    codeLanguage: 'C#',
    memoryDir: 'godot-net',
    bridgesDir: 'godot',
    // Engine files: inherits from godot via `parent` (per path, files only).
    parent: 'godot',
  },
  'unreal-engine-5': {
    id: 'unreal-engine-5',
    displayName: 'Unreal Engine 5',
    codeLanguage: 'C++',
    memoryDir: 'unreal-engine-5',
    bridgesDir: 'unreal-engine-5',
  },
};

export function getEngineConfig(id: string): EngineConfig {
  const config = ENGINE_REGISTRY[id];
  if (!config) {
    throw new Error(ENGINE_REGISTRY_MESSAGES.unknownEngine(id));
  }

  return config;
}

export function getEngineChoices(): Array<{ name: string; value: string }> {
  return Object.values(ENGINE_REGISTRY).map(engine => ({
    name: engine.displayName,
    value: engine.id,
  }));
}

export function getAllEngineIds(): string[] {
  return Object.keys(ENGINE_REGISTRY);
}

/** Parent engine id for engine-file inheritance, or null (no parent or unknown id). */
export function getEngineParent(engineId: string): string | null {
  return ENGINE_REGISTRY[engineId]?.parent ?? null;
}

/** True when the id is a key of ENGINE_REGISTRY (exact, case-sensitive). */
export function isKnownEngineId(engineId: string): boolean {
  return Object.prototype.hasOwnProperty.call(ENGINE_REGISTRY, engineId);
}
