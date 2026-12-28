import { isValidElement, type ComponentType, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Segmented, type Choice } from "../../components";

export interface SettingsGroupSegmentedProps<T extends string> {
  value: T;
  options: readonly Choice<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  tabIdPrefix: string;
  panelIdPrefix: string;
}

export function SettingsGroupSegmented<T extends string>(props: SettingsGroupSegmentedProps<T>) {
  const { value, options, onChange, ariaLabel, tabIdPrefix, panelIdPrefix } = props;
  const SharedSegmented = Segmented as unknown as ComponentType<SettingsGroupSegmentedProps<T>>;
  const probe = (Segmented as unknown as (input: SettingsGroupSegmentedProps<T>) => unknown)(props);

  if (isValidElement<{ role?: string }>(probe) && probe.props.role === "tablist") {
    return <SharedSegmented {...props} />;
  }

  const focusSelectedTab = (nextValue: T, attempt = 0) => {
    if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
    const tablist = Array.from(document.querySelectorAll<HTMLElement>('[role="tablist"]'))
      .find((element) => element.getAttribute("aria-label") === ariaLabel);
    const nextTab = Array.from(tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])
      .find((element) => element.dataset.tabValue === nextValue && element.getAttribute("aria-selected") === "true");
    if (nextTab) {
      nextTab.focus();
    } else if (attempt < 4) {
      window.requestAnimationFrame(() => focusSelectedTab(nextValue, attempt + 1));
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    const enabledOptions = options.flatMap((option, index) => option.disabled ? [] : [{ option, index }]);
    if (enabledOptions.length === 0) return;

    const currentEnabledIndex = enabledOptions.findIndex(({ index }) => index === currentIndex);
    let targetIndex: number;
    switch (event.key) {
      case "ArrowRight":
        targetIndex = (currentEnabledIndex + 1 + enabledOptions.length) % enabledOptions.length;
        break;
      case "ArrowLeft":
        targetIndex = (currentEnabledIndex - 1 + enabledOptions.length) % enabledOptions.length;
        break;
      case "Home":
        targetIndex = 0;
        break;
      case "End":
        targetIndex = enabledOptions.length - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    const target = enabledOptions[targetIndex];
    if (!target) return;
    const nextValue = target.option.value;
    onChange(nextValue);
    window.requestAnimationFrame(() => focusSelectedTab(nextValue));
  };

  return (
    <div className="si-segmented" role="tablist" aria-label={ariaLabel}>
      {options.map((option, index) => {
        const selected = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            id={`${tabIdPrefix}-${option.value}`}
            aria-controls={selected ? `${panelIdPrefix}-${option.value}` : undefined}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            disabled={option.disabled}
            data-tab-value={option.value}
            className={selected ? "active" : ""}
            onClick={() => {
              onChange(option.value);
              window.requestAnimationFrame(() => focusSelectedTab(option.value));
            }}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
