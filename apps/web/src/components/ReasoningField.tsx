// The reasoning level an Agent or a template is set to, of the levels its model has.

import {
  type ChatModelEntry,
  REASONING_LEVELS,
  type ReasoningLevel,
  reasoningLevelUsed,
} from '@bazilion/api-types'
import { modelName } from '../lib/model-facts'
import { SelectField } from './ui/form'

/** A level as the menu names it, the model's default with the level it is where its server says. */
export function reasoningLabel(level: ReasoningLevel, model?: ChatModelEntry): string {
  if (level !== 'default') return level
  return model?.reasoningDefault ? `Model’s default (${model.reasoningDefault})` : 'Model’s default'
}

/**
 * The levels to choose from: the model's own where its server says them, and the model's default
 * for a local model alone, which its server decides. The level already set always stays in the list.
 */
function offered(value: ReasoningLevel, model: ChatModelEntry | undefined): ReasoningLevel[] {
  if (!model) return REASONING_LEVELS
  const levels = model.reasoningLevels
  return REASONING_LEVELS.filter(
    (level) =>
      level === value ||
      (level === 'default' ? model.providerConnect === 'local' : !levels || levels.includes(level)),
  )
}

/** What the chosen level comes to on the model, where that is not the level itself. */
function levelHint(value: ReasoningLevel, model: ChatModelEntry | undefined): string | undefined {
  if (!model) return undefined
  // A name for several models that share no level: none is sent, whatever is chosen.
  if (model.oneOf && model.reasoningLevels?.length === 0)
    return `The models behind ${modelName(model)} share no reasoning level: each answers at its own default.`
  if (value === 'default' && model.reasoningDefault) return undefined
  if (value === 'default')
    return model.providerConnect === 'local'
      ? `${model.providerName} decides how much it reasons.`
      : `${modelName(model)} answers at medium.`
  const levels = model.reasoningLevels
  return levels && !levels.includes(value)
    ? `${modelName(model)} has no ${value}: it answers at ${reasoningLevelUsed(value, levels)}.`
    : undefined
}

export function ReasoningField({
  value,
  model,
  disabled,
  onChange,
}: {
  value: ReasoningLevel
  /** The model it is for; undefined while the models load, or when it is not in Setup. */
  model: ChatModelEntry | undefined
  disabled: boolean
  onChange: (value: ReasoningLevel) => void
}) {
  return (
    <SelectField<ReasoningLevel>
      label="Reasoning"
      value={value}
      options={offered(value, model).map((level) => ({
        value: level,
        label: reasoningLabel(level, model),
      }))}
      hint={levelHint(value, model)}
      disabled={disabled}
      className="max-w-none"
      onChange={onChange}
    />
  )
}
