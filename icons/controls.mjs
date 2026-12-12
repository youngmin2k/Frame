import {
  AlignHorizontalJustifyStart, AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd,
  AlignVerticalJustifyStart, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd,
  AlignHorizontalSpaceBetween, AlignVerticalSpaceBetween,
  createElement, AlignCenter, AlignLeft, AlignRight, ArrowUpRight, Bold, Bug, Camera, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Circle, CircleHelp, Clapperboard, ClipboardPaste, Copy, Diamond, Download, Eclipse, Ellipsis, Eraser, FileText, Focus, FolderOpen,
  BringToFront, Globe, Grid2X2, GripVertical, Group, Highlighter, Image, ImagePlus, Link2, ListTree, LockKeyhole, LockKeyholeOpen, Maximize, MessageSquarePlus, Minimize, Minus, Minimize2, Paintbrush, Palette, PanelTopClose, PanelTopOpen, Pause, Pencil, Pin, Pipette, Play, Plus, SendToBack, Tag,
  RectangleHorizontal, Repeat2, Replace, RotateCw, Save, Search, Shapes, ShieldCheck, SkipBack, SlidersHorizontal, Trash2, Type, Volume2, VolumeX, X,
  Crop, FlipHorizontal2, FlipVertical2, Library, Star, Scissors, SquareLetterS, StepBack, StepForward, Triangle, Ungroup, ZoomIn, ZoomOut,
} from 'lucide';

const timelineMarker = [['path', {
  d: 'M6 2h12a2.5 2.5 0 0 1 2.5 2.5v11.2a2.5 2.5 0 0 1-.9 1.9l-6 5a2.5 2.5 0 0 1-3.2 0l-6-5a2.5 2.5 0 0 1-.9-1.9V4.5A2.5 2.5 0 0 1 6 2Z',
  fill: 'currentColor', stroke: 'none',
}]];

const controls = {
  chevron: ChevronDown, check: Check, pin: Pin, minus: Minus, square: Maximize,
  restore: Minimize, close: X, pen: Pencil, marker: Highlighter, eraser: Eraser, note: Type, shape: Shapes,
  'shape-style': Paintbrush, crop: Crop, 'remove-background': Scissors,
  'drag-file': GripVertical,
  'pdf-cover': FileText,
  'table-of-contents': ListTree,
  'flip-x': FlipHorizontal2, 'flip-y': FlipVertical2, library: Library, favorite: Star,
  palette: Palette, adjust: SlidersHorizontal, eclipse: Eclipse, eyedropper: Pipette, compress: Minimize2, website: Globe, 'open-link': ArrowUpRight, 'replace-link': Replace,
  'video-note': MessageSquarePlus, 'timeline-note': timelineMarker, snapshot: Camera, download: Download,
  rectangle: RectangleHorizontal, ellipse: Circle, diamond: Diamond, triangle: Triangle, line: Minus, arrow: ArrowUpRight, folder: FolderOpen,
  bold: Bold, 'align-left': AlignLeft, 'align-center': AlignCenter, 'align-right': AlignRight,
  'object-align-left': AlignHorizontalJustifyStart, 'object-align-center': AlignHorizontalJustifyCenter, 'object-align-right': AlignHorizontalJustifyEnd,
  'object-align-top': AlignVerticalJustifyStart, 'object-align-middle': AlignVerticalJustifyCenter, 'object-align-bottom': AlignVerticalJustifyEnd,
  'object-space-horizontal': AlignHorizontalSpaceBetween, 'object-space-vertical': AlignVerticalSpaceBetween,
  save: Save, link: Link2, plus: Plus, image: Image, 'add-media': ImagePlus, fit: Focus,
  help: CircleHelp, copy: Copy, paste: ClipboardPaste, trash: Trash2, repeat: Repeat2, play: Play, pause: Pause,
  restart: SkipBack, reload: RotateCw, 'sound-on': Volume2, 'sound-off': VolumeX,
  'zoom-in': ZoomIn, 'zoom-out': ZoomOut,
  'hide-interface': PanelTopClose, 'show-interface': PanelTopOpen,
  search: Search, up: ChevronUp, 'chevron-left': ChevronLeft, 'chevron-right': ChevronRight,
  bug: Bug, group: Group, ungroup: Ungroup,
  arrange: Grid2X2, tag: Tag, lock: LockKeyhole, unlock: LockKeyholeOpen,
  section: SquareLetterS,
  'layer-front': BringToFront, 'layer-back': SendToBack,
  'motion-review': Clapperboard,
  'board-health': ShieldCheck,
  more: Ellipsis, 'step-back': StepBack, 'step-forward': StepForward,
};

export function mount(target, name) {
  if (target.dataset.icon === name && target.firstElementChild) return;
  target.dataset.icon = name;
  target.replaceChildren(createElement(controls[name], { class: 'ui-icon', 'aria-hidden': 'true' }));
}
