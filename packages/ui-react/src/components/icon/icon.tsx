import { LocationIcon } from "#icons/location/location"
import { SidebarIcon } from "#icons/sidebar/sidebar"
import { SidebarRightIcon } from "#icons/sidebar-right/sidebar-right"
import { BotIcon } from "#icons/bot/bot"
import { EditIcon } from "#icons/edit/edit"
import { PersonIcon } from "#icons/person/person"
import { PlusIcon } from "#icons/plus/plus"
import { MinusIcon } from "#icons/minus/minus"
import { MoonIcon } from "#icons/moon/moon"
import { BellIcon } from "#icons/bell/bell"
import { KeyboardIcon } from "#icons/keyboard/keyboard"
import { CodeIcon } from "#icons/code/code"
import { StoreIcon } from "#icons/store/store"
import { GridIcon } from "#icons/grid/grid"
import { LaptopIcon } from "#icons/laptop/laptop"
import { TabletIcon } from "#icons/tablet/tablet"
import { CloudIcon } from "#icons/cloud/cloud"
import { ChipIcon } from "#icons/chip/chip"
import { SearchIcon } from "#icons/search/search"
import { SettingsIcon } from "#icons/settings/settings"
import { PluginsIcon } from "#icons/plugins/plugins"
import { SpacesIcon } from "#icons/spaces/spaces"
import { TasksIcon } from "#icons/roots/roots"
import { RootListIcon } from "#icons/root-list/root-list"
import { CloseIcon } from "#icons/close/close"
import { BackIcon } from "#icons/back/back"
import { ChevronIcon } from "#icons/chevron/chevron"
import { ChevronDownIcon } from "#icons/chevron-down/chevron-down"
import { ChevronUpIcon } from "#icons/chevron-up/chevron-up"
import { ExternalIcon } from "#icons/external/external"
import { CheckIcon } from "#icons/check/check"
import { CheckCircleIcon } from "#icons/check-circle/check-circle"
import { CheckCircleFilledIcon } from "#icons/check-circle-filled/check-circle-filled"
import { StopCircleIcon } from "#icons/stop-circle/stop-circle"
import { StopCircleFilledIcon } from "#icons/stop-circle-filled/stop-circle-filled"
import { CopyIcon } from "#icons/copy/copy"
import { ClockIcon } from "#icons/clock/clock"
import { AlertIcon } from "#icons/alert/alert"
import { RunningIcon } from "#icons/running/running"
import { PhoneEndIcon } from "#icons/phone-end/phone-end"
import { PhoneEndOutlineIcon } from "#icons/phone-end-outline/phone-end-outline"
import { MicrophoneOffIcon } from "#icons/microphone-off/microphone-off"
import { PhoneIcon } from "#icons/phone/phone"
import { MicrophoneIcon } from "#icons/microphone/microphone"
import { FileIcon } from "#icons/file/file"
import { FolderIcon } from "#icons/folder/folder"
import { FolderFilledIcon } from "#icons/folder-filled/folder-filled"
import { ImageIcon } from "#icons/image/image"
import { LinkIcon } from "#icons/link/link"
import { TerminalIcon } from "#icons/terminal/terminal"
import { VoiceIcon } from "#icons/voice/voice"
import { BranchIcon } from "#icons/branch/branch"
import { PublishIcon } from "#icons/publish/publish"
import { ArchiveIcon } from "#icons/archive/archive"
import { TrashIcon } from "#icons/trash/trash"
import { ReactIcon } from "#icons/react/react"
import { ReplyIcon } from "#icons/reply/reply"
import { QuoteIcon } from "#icons/quote/quote"
import { ForwardIcon } from "#icons/forward/forward"
import { LockIcon } from "#icons/lock/lock"
import { EyeIcon } from "#icons/eye/eye"
import { EyeOffIcon } from "#icons/eye-off/eye-off"
import { ActivityIcon } from "#icons/activity/activity"
import { GoalIcon } from "#icons/goal/goal"
import { BoltIcon } from "#icons/bolt/bolt"
import { FilterIcon } from "#icons/filter/filter"
import { SendIcon } from "#icons/send/send"
import { MoreIcon } from "#icons/more/more"
import { ReturnIcon } from "#icons/return/return"
import { ComputersIcon } from "#icons/computers/computers"
import { ArrowDownIcon } from "#icons/arrow-down/arrow-down"
import { ArrowRightIcon } from "#icons/arrow-right/arrow-right"
import { RefreshIcon } from "#icons/refresh/refresh"
import { DownloadIcon } from "#icons/download/download"
import { CameraIcon } from "#icons/camera/camera"
import { InspectIcon } from "#icons/inspect/inspect"
import { SelectIcon } from "#icons/select/select"
import type { IconProps, UiIconName } from "#icons/types"

const icons = {
  location: LocationIcon,
  phone: PhoneIcon,
  "phone-end": PhoneEndIcon,
  "phone-end-outline": PhoneEndOutlineIcon,
  "microphone-off": MicrophoneOffIcon,
  react: ReactIcon,
  bot: BotIcon,
  edit: EditIcon,
  person: PersonIcon,
  sidebar: SidebarIcon,
  "sidebar-right": SidebarRightIcon,
  plus: PlusIcon,
  minus: MinusIcon,
  moon: MoonIcon,
  bell: BellIcon,
  keyboard: KeyboardIcon,
  code: CodeIcon,
  store: StoreIcon,
  grid: GridIcon,
  laptop: LaptopIcon,
  tablet: TabletIcon,
  cloud: CloudIcon,
  chip: ChipIcon,
  search: SearchIcon,
  settings: SettingsIcon,
  plugins: PluginsIcon,
  spaces: SpacesIcon,
  roots: TasksIcon,
  "root-list": RootListIcon,
  close: CloseIcon,
  back: BackIcon,
  chevron: ChevronIcon,
  "chevron-down": ChevronDownIcon,
  "chevron-up": ChevronUpIcon,
  external: ExternalIcon,
  check: CheckIcon,
  "check-circle": CheckCircleIcon,
  "check-circle-filled": CheckCircleFilledIcon,
  "stop-circle": StopCircleIcon,
  "stop-circle-filled": StopCircleFilledIcon,
  copy: CopyIcon,
  clock: ClockIcon,
  alert: AlertIcon,
  running: RunningIcon,
  microphone: MicrophoneIcon,
  file: FileIcon,
  folder: FolderIcon,
  "folder-filled": FolderFilledIcon,
  image: ImageIcon,
  link: LinkIcon,
  terminal: TerminalIcon,
  voice: VoiceIcon,
  branch: BranchIcon,
  publish: PublishIcon,
  archive: ArchiveIcon,
  trash: TrashIcon,
  reply: ReplyIcon,
  quote: QuoteIcon,
  forward: ForwardIcon,
  lock: LockIcon,
  eye: EyeIcon,
  "eye-off": EyeOffIcon,
  activity: ActivityIcon,
  goal: GoalIcon,
  bolt: BoltIcon,
  filter: FilterIcon,
  send: SendIcon,
  more: MoreIcon,
  return: ReturnIcon,
  computers: ComputersIcon,
  "arrow-down": ArrowDownIcon,
  "arrow-right": ArrowRightIcon,
  download: DownloadIcon,
  camera: CameraIcon,
  inspect: InspectIcon,
  refresh: RefreshIcon,
  select: SelectIcon,
} satisfies Readonly<
  Record<UiIconName, (props: IconProps) => React.JSX.Element>
>

export function Icon({
  name,
  ...props
}: IconProps & { readonly name: UiIconName }) {
  const Glyph = icons[name]
  return <Glyph {...props} />
}
