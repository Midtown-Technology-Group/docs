import { BfCombobox, type BfComboboxOption } from "./BfCombobox";

export type BfSelectOption = Pick<BfComboboxOption, "value" | "label" | "description" | "disabled" | "icon">;

export interface BfSelectProps {
  label: string;
  options: BfSelectOption[];
  value: string;
  onValueChange: (value: string) => void;
  hint?: string;
  error?: string;
  placeholder?: string;
  disabled?: boolean;
  loading?: boolean;
  className?: string;
  id?: string;
  name?: string;
  emptyText?: string;
  /** Show a search box in the menu. Defaults to on only for lists longer than SEARCH_THRESHOLD. */
  searchable?: boolean;
}

/** Lists longer than this get a search box by default (e.g. organizations). */
export const SEARCH_THRESHOLD = 8;

/**
 * The app's single styled single-value dropdown. It renders the shared BfCombobox
 * trigger and popover, so every select matches the design system instead of the
 * browser's native control. Do not render a raw <select> anywhere in the app.
 */
export function BfSelect({ options, searchable, placeholder = "Choose an option", ...props }: BfSelectProps) {
  return <BfCombobox
    {...props}
    options={options}
    placeholder={placeholder}
    searchable={searchable ?? options.length > SEARCH_THRESHOLD}
    searchPlaceholder={`Search ${props.label.toLowerCase()}`}
  />;
}
