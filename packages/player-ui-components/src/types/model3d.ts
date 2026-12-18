/**
 * Types for 3D model data structure
 */
import type { ImageInfo, LayoutGroupInfo, ModelGroupInfo, ViewpointsResult } from 'xllayoutcalcs';

export interface ModelPointMetadata {
    modelName?: string;
    modelIndex?: number;
    nodeIndex?: number;
    coordIndex?: number;
    /** 0-based physical string this node is on. */
    stringIndex?: number;
    /** True on the first node of each physical string (where its wire attaches). */
    stringStart?: boolean;
    /** Position in wiring order (xLights `physicalNum`); differs from nodeIndex when
     *  the model is wired right-to-left / top-down etc. */
    wireOrder?: number;
    key?: string;
    itemIndex?: number;
    /** Baked channel-to-RGB mixer derived from xllayoutcalcs `channelRoles`.
     *  Layout: [offset0, r0, g0, b0, offset1, r1, g1, b1, ...].  The hot
     *  render loop sums `bytes[colorIndex + offset_i] / 255 * (r_i, g_i, b_i)`
     *  to produce final RGB.  Shared (by reference) between every point of
     *  the same model — do not mutate. */
    colorMix?: Float32Array;
    /** Largest offset present in `colorMix`; used to bounds-check once per
     *  point instead of per role. */
    colorMixMaxOffset?: number;
    // Brightness and gamma for grouping geometries with same rendering properties
    brightness?: number; // Brightness multiplier (default: 1.0)
    gamma?: number; // Gamma correction value (default: 2.2)
}

/** Placeholder for future per-shape metadata; no fields defined yet. */
export type ModelShapeMetadata = Record<string, unknown>;

export interface ModelMetadata {
    name: string;
    pointCount: number;
    startIndex?: number;
    endIndex?: number;
    pixelSize?: number;
    pixelStyle?: string;
    colorOrder?: string;
    brightness?: number; // Brightness multiplier from colorProfile (default: 1.0)
    gamma?: number; // Gamma correction value from colorProfile (default: 2.2)
    /**
     * Transparency from xLights XML (integer 0–100).
     * 0 = fully opaque, 100 = fully transparent.
     */
    transparency?: number;
    layoutGroup?: string;
    /**
     * 1-based channel of the model's first node (as resolved by xlLayoutCalcs
     * and actually sampled by the preview).
     */
    firstNodeChannel?: number;
}

export interface ModelSetMetadata {
    source?: 'xml' | 'default' | 'unknown';
    dataSource?: string;
    totalModels: number;
    models: ModelMetadata[];
    description: string;
}

export interface Point3D {
    id: string;
    x: number;
    y: number;
    z: number;
    label?: string;
    metadata?: ModelPointMetadata;
    channel?: number;
}

export interface Shape3D {
    id: string;
    type: 'box' | 'sphere' | 'cylinder' | 'plane' | 'custom';
    position: { x: number; y: number; z: number };
    rotation?: { x: number; y: number; z: number };
    scale?: { x: number; y: number; z: number };
    color?: string;
    label?: string;
    metadata?: ModelShapeMetadata;
    points?: Point3D[];
}

export interface ViewObject {
    name: string;
    displayAs: string;
    objFile?: string;
    imageFile?: string; // Path to image file (for DisplayAs="Image")
    transparency?: number; // 0-100, where 0=opaque, 100=fully transparent
    worldPosX: number;
    worldPosY: number;
    worldPosZ: number;
    scaleX: number;
    scaleY: number;
    scaleZ: number;
    rotateX: number;
    rotateY: number;
    rotateZ: number;
    brightness?: number;
    active?: boolean;
    // Channel mapping for live color extraction
    startChannel?: number; // Starting channel index (0-based) for this view object
    channelsPerNode?: number; // Number of channels per node (3=RGB, 4=RGBW, etc.)
    nodeCount?: number; // Number of nodes in this view object
    modelName?: string; // Optional: name of associated model to get channel mapping from
    // Color channel offsets for handling different color orders (RGB, GRB, etc.)
    rOffset?: number; // Red channel offset (0, 1, or 2)
    gOffset?: number; // Green channel offset (0, 1, or 2)
    bOffset?: number; // Blue channel offset (0, 1, or 2)

    /** Set when this view object is actually an Image *model* (carries
     *  channel data + offBrightness/whiteAsAlpha/customColor).  Drives the
     *  live-tinted shader path in ImagePlane. */
    imageInfo?: ImageInfo;
    /** Column-major 4×4 world transform for Image-model view objects.
     *  When present, ImagePlane applies this directly and ignores the
     *  worldPos / scale / rotate fields above. */
    worldMatrix?: number[];
}

export interface Model3DData {
    version?: string;
    name?: string;
    points: Point3D[];
    shapes?: Shape3D[];
    metadata?: ModelSetMetadata;
}

export interface LayoutSettings {
    backgroundImage?: string; // Show-folder-relative path to background image
    backgroundBrightness?: number; // 0-100 brightness for the background image
    previewWidth?: number; // Layout preview canvas width in pixels
    previewHeight?: number; // Layout preview canvas height in pixels
    /** xLights "Fill": stretch the background to the preview. Off keeps the image aspect. */
    scaleImage?: boolean;
    /** xLights LayoutMode3D: true = 3D layout, false = 2D, absent = unspecified. */
    layoutMode3D?: boolean;
    layoutGroups?: LayoutGroupInfo[];
    /** Model groups as listed in the layout; a preview also shows the members of its groups. */
    modelGroups?: ModelGroupInfo[];
    /** xLights saved camera viewpoints (from `<Viewpoints>` in xlights_rgbeffects.xml). */
    viewpoints?: ViewpointsResult;
}

export interface SelectionState {
    selectedIds: Set<string>;
    hoveredId: string | null;
}
