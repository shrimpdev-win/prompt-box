// PromptBox UI kit: dense desktop controls. Import everything from here;
// this module also loads the design tokens and base styles.
import '../styles/tokens.css';
import '../styles/base.css';

export { Icon } from './Icon';
export type { IconName, IconProps } from './Icon';

export { Button } from './Button';
export type { ButtonProps, ButtonSize, ButtonVariant } from './Button';

export { IconButton } from './IconButton';
export type { IconButtonProps } from './IconButton';

export { SplitButton } from './SplitButton';
export type { SplitButtonProps } from './SplitButton';

export { TextBox } from './TextBox';
export type { TextBoxProps } from './TextBox';

export { TextArea } from './TextArea';
export type { TextAreaProps } from './TextArea';

export { Select } from './Select';
export type { SelectOption, SelectProps } from './Select';

export { Checkbox } from './Checkbox';
export type { CheckboxProps } from './Checkbox';

export { ToggleSwitch } from './ToggleSwitch';
export type { ToggleSwitchProps } from './ToggleSwitch';

export { Tag } from './Tag';
export type { TagProps } from './Tag';

export { VariableChip } from './VariableChip';
export type { VariableChipProps } from './VariableChip';

export { Kbd } from './Kbd';
export type { KbdProps } from './Kbd';

export { InfoBar } from './InfoBar';
export type { InfoBarProps, InfoBarSeverity } from './InfoBar';

export { Dialog } from './Dialog';
export type { DialogAction, DialogPrimaryAction, DialogProps } from './Dialog';

export { ContextMenu, Menu, MenuBar, ariaShortcut, isMenuDivider } from './Menu';
export type {
  ContextMenuProps,
  MenuActionItem,
  MenuBarMenu,
  MenuBarProps,
  MenuDividerItem,
  MenuItem,
  MenuProps,
  MenuTriggerProps,
} from './Menu';

export { TabList, tabId, tabPanelId, tabPanelProps } from './Tabs';
export type { TabItem, TabListProps } from './Tabs';

export { Toolbar, ToolbarSeparator } from './Toolbar';
export type { ToolbarProps } from './Toolbar';

export { Splitter } from './Splitter';
export type { SplitterProps } from './Splitter';

export { ProgressRing } from './ProgressRing';
export type { ProgressRingProps } from './ProgressRing';

export { isTextEntry } from './utils';