import type { Catalog } from '../shared/protocol'

export interface ModelDefault { model: string; level: string }

const storageKey = 'pine.modelDefault'

export function readModelDefault(): ModelDefault | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (typeof value?.model === 'string' && typeof value.level === 'string') {
      return { model: value.model, level: value.level }
    }
  } catch { /* Missing access or malformed data: keep using Pi's defaults. */ }
}

export function writeModelDefault(choice: ModelDefault | undefined) {
  if (choice) localStorage.setItem(storageKey, JSON.stringify(choice))
  else localStorage.removeItem(storageKey)
}

// Leave unsupported levels unset so usePine can apply its usual fallback.
export function defaultForDraft(choice: ModelDefault | undefined, catalog: Catalog | undefined, draft: Partial<ModelDefault>) {
  if (!choice || draft.model || draft.level) return
  const model = catalog?.models.find(m => m.key === choice.model)
  if (model) return model.levels.includes(choice.level) ? choice : { model: model.key }
}
