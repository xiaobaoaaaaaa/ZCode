import { LockKeyholeIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  EDITABLE_INPUT_MODALITIES,
  type ProviderModelInputFormatDraft,
} from "@/settings/model-provider-section/ProviderModelMetadata.js";
import { modelEditorControlStyle } from "@/settings/model-provider-section/modelEditorControlStyle.js";
import { ModelOptionCheckbox } from "@/settings/model-provider-section/ProviderModelMetadataFields.js";

const INPUT_MODALITY_OPTIONS = [["text", "supportsText"], ...EDITABLE_INPUT_MODALITIES] as const;

type VisibleModelFormat = (typeof INPUT_MODALITY_OPTIONS)[number][0];
type ProviderModelInputFormatOverlay = Partial<
  Record<keyof ProviderModelInputFormatDraft, boolean | null>
>;

function ModalityOption({
  modality,
  selected,
  disabled = false,
  overridden = false,
  onToggle,
}: {
  modality: VisibleModelFormat;
  selected: boolean;
  disabled?: boolean;
  overridden?: boolean;
  onToggle?: () => void;
}) {
  const { intl } = useZCodeIntl();
  return (
    <Button
      type="button"
      variant="outline"
      size="lg"
      aria-pressed={selected}
      disabled={disabled}
      data-selected={selected}
      data-personal-override={overridden}
      data-model-input-modality={modality}
      className={cn(
        "gap-2 px-3 disabled:opacity-100",
        modelEditorControlStyle(overridden, selected),
      )}
      onClick={onToggle}
    >
      <ModelOptionCheckbox selected={selected} />
      <span>{intl.formatMessage({ id: `settings.modelProvider.modality.${modality}` })}</span>
      {disabled ? (
        <LockKeyholeIcon
          className="size-3.5 shrink-0 text-foreground-subtle"
          aria-hidden="true"
          data-model-modality-lock="true"
        />
      ) : null}
    </Button>
  );
}

export function ProviderModelInputModalityOptions({
  value,
  onChange,
  personalValue,
  overrideFields,
}: {
  value: ProviderModelInputFormatDraft;
  onChange: (value: ProviderModelInputFormatDraft) => void;
  personalValue?: ProviderModelInputFormatOverlay | null;
  overrideFields?: ReadonlySet<string>;
}) {
  const { intl } = useZCodeIntl();
  return (
    <div className="flex flex-wrap gap-2">
      {INPUT_MODALITY_OPTIONS.map(([modality, field]) => {
        const disabled = modality === "text";
        const overridden =
          !disabled &&
          (overrideFields
            ? overrideFields.has(`inputFormatValue.${field}`)
            : personalValue?.[field] !== undefined);
        return (
          <div key={modality}>
            <ModalityOption
              modality={modality}
              selected={disabled || value[field]}
              disabled={disabled}
              overridden={overridden}
              onToggle={
                disabled
                  ? undefined
                  : () => onChange({ ...value, supportsText: true, [field]: !value[field] })
              }
            />
          </div>
        );
      })}
      {value.supportsAudio && (
        <p className="basis-full text-ui-sm text-foreground-subtle" data-model-audio-hint="true">
          {intl.formatMessage({ id: "settings.modelProvider.audioInputHint" })}
        </p>
      )}
    </div>
  );
}
