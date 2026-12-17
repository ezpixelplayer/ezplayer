import React, { useRef, useMemo, useCallback, useEffect, useState } from 'react';
import { PREVIEW_GL_CANDIDATES, type PreviewGlAttributes } from './webglSupport';
import { Canvas, useThree, useFrame } from '@react-three/fiber';
import { OrthographicCamera, MapControls } from '@react-three/drei';
import { RenderBridge, type PreviewRenderHandle } from './RenderBridge';
import * as THREE from 'three';
import { Typography } from '@mui/material';
import { Box } from '../box/Box';
import { ControlHints } from './ControlHints';
import type { Point3D, Shape3D, ModelMetadata, LayoutSettings } from '../../types/model3d';
import { LatestFrameRingBuffer } from '@ezplayer/ezplayer-core';
import { GeometryManager } from './geometryManager';
import { getGammaFromModelConfiguration } from './pointShaders';
import { MovingHeadMarkers2D } from './MovingHeadMarkers2D';
import { SceneObjectsLayer } from './SceneObjectsLayer';
import type { MhFixtureInfo } from 'xllayoutcalcs';
import { type AssetResolver, createShowFileResolver } from '../../services/assetResolver';

export interface CameraState2D {
    position: [number, number, number];
    zoom: number;
    target: [number, number, number];
}

export interface Viewer2DProps {
    points: Point3D[];
    shapes?: Shape3D[];
    liveData?: LatestFrameRingBuffer;
    selectedIds?: Set<string>;
    hoveredId?: string | null;
    onPointClick?: (pointId: string) => void;
    onPointHover?: (pointId: string | null) => void;
    viewPlane?: 'xy' | 'xz' | 'yz';
    pointSize?: number; // Base point size (will be multiplied by pixelSizeMultiplier)
    selectedModelNames?: Set<string>;
    /** 0..1: how solid the selection color is over a selected model's own colors. Default 1. */
    selectionStrength?: number;
    modelMetadata?: ModelMetadata[];
    layoutSettings?: LayoutSettings;
    frameServerUrl?: string;
    /**
     * Resolves an asset path (background image / texture) to a fetchable URL. Built by
     * `Preview3D` from `layoutAssets` + `frameServerUrl`. When omitted, the background
     * image plane falls back to constructing show-file URLs from `frameServerUrl` directly.
     */
    assetResolver?: AssetResolver;
    movingHeadFixtures?: MhFixtureInfo[];
    backgroundBrightness?: number; // 0-100, affects background images only
    brightnessMultiplier?: number; // 0-200 percent from the preview Brightness slider
    pixelSizeMultiplier?: number; // Multiplier for pixel size (from settings)
    cameraState?: CameraState2D | null; // Saved camera state to restore
    onCameraStateChange?: (state: CameraState2D) => void; // Callback when camera state changes
    shouldAutoFit?: boolean; // Whether to auto-fit camera (for reset view)
    onAutoFitComplete?: () => void; // Callback when auto-fit completes
    cameraStateLoaded?: boolean; // Whether camera state has been loaded from storage
    onGetCurrentCameraState?: (getter: () => CameraState2D | null) => void; // Callback to register a function that gets current camera state
    fillContainer?: boolean;
    /** Stop the r3f frameloop; frames render only via `PreviewRenderHandle.renderFrame`.
     *  Used for deterministic offline rendering (video export). */
    renderOnDemand?: boolean;
    /** Context attributes the WebGL probe found to work; the default set otherwise. */
    glAttributes?: PreviewGlAttributes;
    /** Registers an imperative handle for fixed-size, frame-stepped rendering (null on unmount). */
    onRenderHandle?: (handle: PreviewRenderHandle | null) => void;
}

export function Optimized2DPointCloud({
    points,
    liveData,
    selectedIds,
    hoveredId,
    pointSize,
    viewPlane,
    selectedModelNames,
    selectionStrength,
    modelMetadata,
    pixelSizeMultiplier,
}: {
    points: Point3D[];
    liveData?: LatestFrameRingBuffer;
    selectedIds?: Set<string>;
    hoveredId?: string | null;
    pointSize?: number;
    viewPlane: 'xy' | 'xz' | 'yz';
    selectedModelNames?: Set<string>;
    /** 0..1: how solid the selection color is over a selected model's own colors. Default 1. */
    selectionStrength?: number;
    modelMetadata?: ModelMetadata[];
    pixelSizeMultiplier?: number;
}) {
    const geometryManagerRef = useRef<GeometryManager | null>(null);
    const selectionStrengthRef = useRef(selectionStrength);
    selectionStrengthRef.current = selectionStrength;
    const [group, setGroup] = useState<THREE.Group | null>(null);
    const animationTimeRef = useRef(0);

    // Initialize geometry manager
    useEffect(() => {
        if (!points || points.length === 0) {
            setGroup(null);
            return;
        }

        // Clean up previous geometry manager and group first
        const prevManager = geometryManagerRef.current;
        if (prevManager) {
            prevManager.dispose();
            geometryManagerRef.current = null;
        }
        setGroup(null); // Clear old group immediately

        // Extract gamma explicitly from model configuration (or use default)
        const gamma = getGammaFromModelConfiguration(points);

        // Create map of modelName -> pixelSize from model metadata
        const modelPixelSizeMap = new Map<string, number>();
        // Create map of modelName -> pixelStyle from model metadata
        const modelPixelStyleMap = new Map<string, string>();
        // Create map of modelName -> transparency (0–100) from model metadata
        const modelTransparencyMap = new Map<string, number>();
        if (modelMetadata) {
            modelMetadata.forEach((model) => {
                if (model.pixelSize !== undefined) {
                    modelPixelSizeMap.set(model.name, model.pixelSize);
                }
                if (model.pixelStyle !== undefined) {
                    modelPixelStyleMap.set(model.name, model.pixelStyle);
                }
                if (model.transparency !== undefined) {
                    modelTransparencyMap.set(model.name, model.transparency);
                }
            });
        }

        const uniforms = {
            time: 0,
            brightness: 1.0,
            // Note: gamma is passed explicitly via options, not hardcoded here
            selectedColor: new THREE.Vector3(1.0, 1.0, 0.0), // Yellow
            hoveredColor: new THREE.Vector3(1.0, 1.0, 1.0), // White
            useLiveData: 0.0,
            totalPointCount: points.length,
        };

        const manager = new GeometryManager(points, uniforms, {
            pointSize,
            viewPlane,
            gamma,
            modelPixelSizeMap,
            modelPixelStyleMap,
            modelTransparencyMap,
            pixelSizeMultiplier: pixelSizeMultiplier ?? 1.0,
        });
        manager.initializeGroups();
        geometryManagerRef.current = manager;

        // Create group to hold all point objects
        const nextGroup = new THREE.Group();
        manager.getPointObjects().forEach((pointsObj) => {
            nextGroup.add(pointsObj);
        });
        // Wiring-order overlay for selected models (populated on selection).
        nextGroup.add(manager.getWiringGroup());
        setGroup(nextGroup);

        return () => {
            if (geometryManagerRef.current) {
                geometryManagerRef.current.dispose();
                geometryManagerRef.current = null;
            }
            setGroup(null);
        };
        // NOTE: pixelSizeMultiplier is intentionally excluded — it is applied
        // via a cheap uniform update in useFrame, not a full geometry rebuild.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [points, pointSize, viewPlane, modelMetadata]);

    // Keep pixelSizeMultiplier in a ref so useFrame can apply it cheaply.
    const pixelSizeMultiplierRef = useRef(pixelSizeMultiplier ?? 1.0);
    pixelSizeMultiplierRef.current = pixelSizeMultiplier ?? 1.0;

    // Reset animation time when selected models change
    useEffect(() => {
        animationTimeRef.current = 0;
    }, [selectedModelNames]);

    // Update states when selection/hover changes
    useEffect(() => {
        if (!geometryManagerRef.current) return;
        geometryManagerRef.current.updateStates(selectedIds, hoveredId, selectedModelNames);
    }, [selectedIds, hoveredId, selectedModelNames]);

    // Update animation time, point sizes, and multiplier
    useFrame((_state, delta) => {
        if (!geometryManagerRef.current) return;

        // Apply pixel-size multiplier changes (cheap uniform update, < 1ms)
        geometryManagerRef.current.updatePixelSizeMultiplier(pixelSizeMultiplierRef.current);

        animationTimeRef.current += delta;

        // Update time for procedural colors
        geometryManagerRef.current.setSelectionStrength(selectionStrengthRef.current ?? 1);
        geometryManagerRef.current.updateTime(animationTimeRef.current);

        // Update live data colors
        geometryManagerRef.current.updateLiveDataColors(liveData);
    });

    if (!group) return null;

    // Key on the group itself: remounting the same object under a new key breaks r3f's later swap.
    return <primitive key={group.uuid} object={group} />;
}

interface Shape2DMeshProps {
    shape: Shape3D;
    isSelected: boolean;
    isHovered: boolean;
    viewPlane: 'xy' | 'xz' | 'yz';
    onClick: (shapeId: string) => void;
    onHover: (shapeId: string | null) => void;
}

function Shape2DMesh({ shape, isSelected, isHovered, viewPlane, onClick, onHover }: Shape2DMeshProps) {
    const position = useMemo((): [number, number, number] => {
        switch (viewPlane) {
            case 'xy':
                return [shape.position.x, shape.position.y, 0];
            case 'xz':
                return [shape.position.x, 0, shape.position.z];
            case 'yz':
                return [0, shape.position.y, shape.position.z];
            default:
                return [shape.position.x, shape.position.y, 0];
        }
    }, [shape.position, viewPlane]);

    const color = isSelected ? '#ffff00' : isHovered ? '#00ffff' : shape.color || '#ffffff';

    const handleClick = useCallback(
        (e: { stopPropagation: () => void }) => {
            e.stopPropagation();
            onClick(shape.id);
        },
        [onClick, shape.id],
    );

    const handlePointerOver = useCallback(
        (e: { stopPropagation: () => void }) => {
            e.stopPropagation();
            onHover(shape.id);
        },
        [onHover, shape.id],
    );

    const handlePointerOut = useCallback(
        (e: { stopPropagation: () => void }) => {
            e.stopPropagation();
            onHover(null);
        },
        [onHover],
    );

    return (
        <mesh
            position={position}
            onClick={handleClick}
            onPointerOver={handlePointerOver}
            onPointerOut={handlePointerOut}
        >
            <circleGeometry args={[0.5, 32]} />
            <meshStandardMaterial color={color} wireframe={isSelected || isHovered} />
        </mesh>
    );
}

// Component to handle click events with raycasting (adapted for 2D view planes)
function ClickHandler2D({
    points,
    onPointClick,
    pointSize,
    viewPlane,
}: {
    points: Point3D[];
    onPointClick?: (pointId: string) => void;
    pointSize?: number;
    viewPlane: 'xy' | 'xz' | 'yz';
}) {
    const { camera, raycaster, gl } = useThree();

    useEffect(() => {
        if (!onPointClick) return;

        const handleClick = (event: MouseEvent) => {
            // Get mouse position in normalized device coordinates
            const rect = gl.domElement.getBoundingClientRect();
            const mouse = new THREE.Vector2();
            mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

            // Update raycaster with camera and mouse position
            raycaster.setFromCamera(mouse, camera);

            // Get all points as 2D positions based on view plane
            const pointPositions = points.map((p) => {
                switch (viewPlane) {
                    case 'xy':
                        return new THREE.Vector3(p.x, p.y, 0);
                    case 'xz':
                        return new THREE.Vector3(p.x, 0, p.z);
                    case 'yz':
                        return new THREE.Vector3(0, p.y, p.z);
                }
            });
            const pointSizeValue = pointSize || 3.0;

            // Calculate threshold based on point size and camera distance
            // Use a more generous threshold for point selection
            const cameraDistance = camera.position.distanceTo(
                points.length > 0
                    ? (() => {
                          const firstPoint = points[0];
                          switch (viewPlane) {
                              case 'xy':
                                  return new THREE.Vector3(firstPoint.x, firstPoint.y, 0);
                              case 'xz':
                                  return new THREE.Vector3(firstPoint.x, 0, firstPoint.z);
                              case 'yz':
                                  return new THREE.Vector3(0, firstPoint.y, firstPoint.z);
                          }
                      })()
                    : new THREE.Vector3(0, 0, 0),
            );
            const threshold = Math.max(pointSizeValue * 0.05, cameraDistance * 0.01);

            // Find the closest point to the ray
            let closestIndex = -1;
            let minDistance = Infinity;

            pointPositions.forEach((position, index) => {
                const distance = raycaster.ray.distanceToPoint(position);
                if (distance < threshold && distance < minDistance) {
                    minDistance = distance;
                    closestIndex = index;
                }
            });

            // If a point was found, trigger click handler
            if (closestIndex >= 0 && closestIndex < points.length) {
                onPointClick(points[closestIndex].id);
            }
        };

        gl.domElement.addEventListener('click', handleClick);
        return () => {
            gl.domElement.removeEventListener('click', handleClick);
        };
    }, [onPointClick, points, raycaster, camera, gl, pointSize, viewPlane]);

    return null;
}

// Component to handle hover events with raycasting (adapted for 2D view planes)
function HoverHandler2D({
    points,
    onPointHover,
    pointSize,
    viewPlane,
}: {
    points: Point3D[];
    onPointHover?: (pointId: string | null) => void;
    pointSize?: number;
    viewPlane: 'xy' | 'xz' | 'yz';
}) {
    const { camera, raycaster, gl } = useThree();

    // Memoize 2D point positions to avoid recreating them on every mousemove
    const pointPositionsRef = useRef<THREE.Vector3[]>([]);
    const centerPointRef = useRef<THREE.Vector3 | null>(null);
    const currentHoveredIdRef = useRef<string | null>(null);
    const lastUpdateTimeRef = useRef<number>(0);
    const throttleDelay = 16; // ~60fps max update rate

    // Pre-compute point positions when points or viewPlane changes
    useEffect(() => {
        if (points.length === 0) {
            pointPositionsRef.current = [];
            centerPointRef.current = null;
            return;
        }

        // Pre-compute all 2D positions once
        pointPositionsRef.current = points.map((p) => {
            switch (viewPlane) {
                case 'xy':
                    return new THREE.Vector3(p.x, p.y, 0);
                case 'xz':
                    return new THREE.Vector3(p.x, 0, p.z);
                case 'yz':
                    return new THREE.Vector3(0, p.y, p.z);
            }
        });

        // Pre-compute center point for camera distance calculation
        const firstPoint = points[0];
        switch (viewPlane) {
            case 'xy':
                centerPointRef.current = new THREE.Vector3(firstPoint.x, firstPoint.y, 0);
                break;
            case 'xz':
                centerPointRef.current = new THREE.Vector3(firstPoint.x, 0, firstPoint.z);
                break;
            case 'yz':
                centerPointRef.current = new THREE.Vector3(0, firstPoint.y, firstPoint.z);
                break;
        }
    }, [points, viewPlane]);

    useEffect(() => {
        if (!onPointHover) return;

        const handleMouseMove = (event: MouseEvent) => {
            // Throttle updates to ~60fps
            const now = performance.now();
            if (now - lastUpdateTimeRef.current < throttleDelay) {
                return;
            }
            lastUpdateTimeRef.current = now;

            // Get mouse position in normalized device coordinates
            const rect = gl.domElement.getBoundingClientRect();
            const mouse = new THREE.Vector2();
            mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

            // Update raycaster with camera and mouse position
            raycaster.setFromCamera(mouse, camera);

            // Use pre-computed point positions
            const pointPositions = pointPositionsRef.current;
            if (pointPositions.length === 0) {
                if (currentHoveredIdRef.current !== null) {
                    currentHoveredIdRef.current = null;
                    onPointHover(null);
                }
                return;
            }

            const pointSizeValue = pointSize || 3.0;

            // Calculate threshold based on point size and camera distance
            // Cache camera distance calculation (only recalculate if center point exists)
            const centerPoint = centerPointRef.current;
            const cameraDistance = centerPoint ? camera.position.distanceTo(centerPoint) : 1000; // fallback distance
            const threshold = Math.max(pointSizeValue * 0.15, cameraDistance * 0.02);

            // Find the closest point to the ray
            let closestIndex = -1;
            let minDistance = Infinity;

            // Use pre-computed positions instead of creating new ones
            for (let i = 0; i < pointPositions.length; i++) {
                const distance = raycaster.ray.distanceToPoint(pointPositions[i]);
                if (distance < threshold && distance < minDistance) {
                    minDistance = distance;
                    closestIndex = i;
                }
            }

            // Only update state if hovered point actually changed
            const newHoveredId = closestIndex >= 0 && closestIndex < points.length ? points[closestIndex].id : null;

            if (newHoveredId !== currentHoveredIdRef.current) {
                currentHoveredIdRef.current = newHoveredId;
                onPointHover(newHoveredId);
            }
        };

        const handleMouseLeave = () => {
            // Clear hover when mouse leaves the canvas
            if (currentHoveredIdRef.current !== null) {
                currentHoveredIdRef.current = null;
                onPointHover(null);
            }
        };

        gl.domElement.addEventListener('mousemove', handleMouseMove);
        gl.domElement.addEventListener('mouseleave', handleMouseLeave);
        return () => {
            gl.domElement.removeEventListener('mousemove', handleMouseMove);
            gl.domElement.removeEventListener('mouseleave', handleMouseLeave);
        };
    }, [onPointHover, points, raycaster, camera, gl, pointSize, viewPlane]);

    return null;
}

// ---------------------------------------------------------------------------
// Background image plane for the 2D preview (from xLights layout settings)
// ---------------------------------------------------------------------------

function BackgroundImage2D({
    layoutSettings,
    assetResolver,
    backgroundBrightnessOverride,
    brightnessMultiplier,
}: {
    layoutSettings: LayoutSettings;
    assetResolver: AssetResolver;
    backgroundBrightnessOverride?: number;
    brightnessMultiplier?: number;
}) {
    const [texture, setTexture] = useState<THREE.Texture | null>(null);
    const {
        backgroundImage,
        backgroundBrightness: layoutBrightness,
        previewWidth,
        previewHeight,
        scaleImage,
    } = layoutSettings;
    // Use override if provided, otherwise use layout setting
    const backgroundBrightness =
        backgroundBrightnessOverride !== undefined ? backgroundBrightnessOverride : layoutBrightness;

    useEffect(() => {
        if (!backgroundImage) return;
        const url = assetResolver(backgroundImage);
        if (!url) return;

        let disposed = false;

        const loader = new THREE.TextureLoader();
        loader.load(
            url,
            (tex) => {
                if (disposed) {
                    tex.dispose();
                    return;
                }
                tex.colorSpace = THREE.SRGBColorSpace;
                tex.generateMipmaps = false;
                tex.minFilter = THREE.LinearFilter;
                tex.magFilter = THREE.LinearFilter;
                setTexture(tex);
            },
            undefined,
            (err) => {
                if (!disposed) {
                    console.error(`[BackgroundImage2D] Failed to load "${backgroundImage}":`, err);
                }
            },
        );

        return () => {
            disposed = true;
            setTexture((prev) => {
                if (prev) prev.dispose();
                return null;
            });
        };
    }, [backgroundImage, assetResolver]);

    if (!texture || !previewWidth || !previewHeight) return null;

    // Brightness: 0-100 → color multiplier matching xLights.
    // xLights does: output = texture_sRGB * (brightness/100) in the fragment shader
    // with no color management.  With the texture in SRGBColorSpace, Three.js decodes
    // both texture and color from sRGB to linear for the shader multiply, then encodes
    // back to sRGB for output.  The conversions cancel:
    //   output_sRGB = ((s^2.2) * (bf^2.2))^(1/2.2) = s * bf
    // This matches xLights exactly.
    // toneMapped=false bypasses R3F's default ACESFilmic tone mapping which would
    // otherwise darken/compress the result.
    // The preview Brightness slider scales the layout brightness, as Viewer3D does for
    // image view objects. Clamped so 200% cannot blow out the image.
    const sliderScale = (brightnessMultiplier ?? 100) / 100;
    const bf = Math.max(0, Math.min(1, ((backgroundBrightness ?? 100) / 100) * sliderScale));
    const brightnessColor = new THREE.Color().setRGB(bf, bf, bf, THREE.SRGBColorSpace);

    // xLights ModelPreview::Render: with "Fill" (scaleImage) off, the image keeps its
    // aspect ratio, fits inside the preview canvas, and is anchored at the origin.
    let planeWidth = previewWidth;
    let planeHeight = previewHeight;
    if (!scaleImage) {
        const img = texture.image as { width?: number; height?: number } | undefined;
        const nscaleh = img?.height ? img.height / previewHeight : 1;
        const nscalew = img?.width ? img.width / previewWidth : 1;
        if (nscalew < nscaleh) {
            planeWidth = previewWidth * (nscalew / nscaleh);
        } else {
            planeHeight = previewHeight * (nscaleh / nscalew);
        }
    }

    // The plane spans (0,0) to (planeWidth, planeHeight). Drawn first and out of
    // the depth buffer, so it sits behind everything whatever its Z.
    return (
        <mesh position={[planeWidth / 2, planeHeight / 2, -1]} renderOrder={-1}>
            <planeGeometry args={[planeWidth, planeHeight]} />
            <meshBasicMaterial
                map={texture}
                depthWrite={false}
                side={THREE.FrontSide}
                color={brightnessColor}
                toneMapped={false}
            />
        </mesh>
    );
}

function Scene2DContent({
    points,
    shapes,
    liveData,
    selectedIds,
    hoveredId,
    onPointClick,
    onPointHover,
    viewPlane,
    pointSize,
    selectedModelNames,
    selectionStrength,
    modelMetadata,
    layoutSettings,
    frameServerUrl,
    assetResolver,
    movingHeadFixtures,
    backgroundBrightness,
    brightnessMultiplier,
    pixelSizeMultiplier,
    cameraState,
    onCameraStateChange,
    shouldAutoFit,
    onAutoFitComplete,
    cameraStateLoaded,
    onGetCurrentCameraState,
}: {
    points: Point3D[];
    shapes?: Shape3D[];
    liveData?: LatestFrameRingBuffer;
    selectedIds?: Set<string>;
    hoveredId?: string | null;
    onPointClick?: (pointId: string) => void;
    onPointHover?: (pointId: string | null) => void;
    viewPlane: 'xy' | 'xz' | 'yz';
    pointSize?: number;
    selectedModelNames?: Set<string>;
    /** 0..1: how solid the selection color is over a selected model's own colors. Default 1. */
    selectionStrength?: number;
    modelMetadata?: ModelMetadata[];
    layoutSettings?: LayoutSettings;
    frameServerUrl?: string;
    assetResolver?: AssetResolver;
    movingHeadFixtures?: MhFixtureInfo[];
    backgroundBrightness?: number;
    brightnessMultiplier?: number;
    pixelSizeMultiplier?: number;
    cameraState?: CameraState2D | null;
    onCameraStateChange?: (state: CameraState2D) => void;
    shouldAutoFit?: boolean;
    onAutoFitComplete?: () => void;
    cameraStateLoaded?: boolean;
    onGetCurrentCameraState?: (getter: () => CameraState2D | null) => void;
}) {
    const { camera, controls } = useThree();
    const getThree = useThree((s) => s.get);
    const hasRestoredCameraRef = useRef(false);
    const lastCameraStateRef = useRef<CameraState2D | null>(null);
    const lastCameraStatePropRef = useRef<CameraState2D | null | undefined>(cameraState);
    const [restoreTrigger, setRestoreTrigger] = useState(0);

    // Keep onGetCurrentCameraState in a ref so the camera-tracking effect
    // doesn't tear down / rebuild every time Preview3D re-renders with a new
    // inline callback reference.
    const onGetCurrentCameraStateRef = useRef(onGetCurrentCameraState);
    onGetCurrentCameraStateRef.current = onGetCurrentCameraState;

    // Reset restore flag when cameraState prop changes (compare by value, not reference)
    useEffect(() => {
        const currentStateStr = JSON.stringify(cameraState);
        const lastStateStr = JSON.stringify(lastCameraStatePropRef.current);
        if (currentStateStr !== lastStateStr) {
            hasRestoredCameraRef.current = false;
            setRestoreTrigger((prev) => prev + 1);
            lastCameraStatePropRef.current = cameraState;
        }
    }, [cameraState]);

    // Restore saved camera state
    useEffect(() => {
        // Wait for camera state to be loaded before attempting restore
        if (cameraStateLoaded === false) {
            return;
        }

        // If no camera state to restore, skip
        if (!cameraState) {
            return;
        }

        // Wait for scene to be ready
        if (points.length === 0) {
            return;
        }

        // If already restored this camera state, skip
        if (hasRestoredCameraRef.current) {
            return;
        }

        // Wait for controls to be ready - retry with a delay if not ready
        if (!controls) {
            const retryTimeout = setTimeout(() => {
                setRestoreTrigger((prev) => prev + 1);
            }, 100);
            return () => clearTimeout(retryTimeout);
        }

        const mapControls = controls as unknown as { target: THREE.Vector3; update?: () => void };
        if (!mapControls || !mapControls.target) {
            const retryTimeout = setTimeout(() => {
                setRestoreTrigger((prev) => prev + 1);
            }, 100);
            return () => clearTimeout(retryTimeout);
        }

        if (camera instanceof THREE.OrthographicCamera) {
            camera.position.set(cameraState.position[0], cameraState.position[1], cameraState.position[2]);
            camera.zoom = cameraState.zoom;
            camera.updateProjectionMatrix();
            camera.updateMatrixWorld();
        }

        // Restore controls target
        mapControls.target.set(cameraState.target[0], cameraState.target[1], cameraState.target[2]);

        // Update controls to apply the changes
        if (mapControls.update) {
            mapControls.update();
        }

        // Mark as restored after ensuring the values are set
        // Use a small delay to ensure the camera state is fully applied
        const restoreTimeout = setTimeout(() => {
            hasRestoredCameraRef.current = true;
        }, 100);

        return () => {
            clearTimeout(restoreTimeout);
        };
    }, [cameraState, camera, controls, points.length, cameraStateLoaded, restoreTrigger]);

    // Reset restore flag when shouldAutoFit becomes true
    useEffect(() => {
        if (shouldAutoFit) {
            hasRestoredCameraRef.current = false;
        }
    }, [shouldAutoFit]);

    // Scale the far plane to the scene so very large layouts are not cut off.
    useEffect(() => {
        if (points.length === 0) return;
        const box = new THREE.Box3();
        const v = new THREE.Vector3();
        points.forEach((point) => box.expandByPoint(v.set(point.x, point.y, point.z)));
        const size = box.getSize(v);
        camera.far = Math.max(50000, Math.max(size.x, size.y, size.z) * 20);
        camera.updateProjectionMatrix();
    }, [points, camera]);

    // Auto-fit camera to scene (only when shouldAutoFit is true or no saved state)
    useEffect(() => {
        if (points.length === 0) return;

        // Wait for camera state to be loaded before deciding whether to auto-fit
        if (cameraStateLoaded === false) {
            return;
        }

        // If we have a saved camera state, NEVER auto-fit unless explicitly requested
        // (restoration will happen in the restore effect)
        if (cameraState && !shouldAutoFit) {
            // Only skip if restoration hasn't completed yet - give it one more frame
            if (!hasRestoredCameraRef.current) {
                // Defer to next frame to allow restore to complete
                requestAnimationFrame(() => {
                    // If still not restored after a frame, restoration might have failed
                    // but we still won't auto-fit if cameraState exists
                });
                return;
            }
            // Restoration completed, skip auto-fit
            return;
        }

        const box = new THREE.Box3();
        points.forEach((point) => {
            let x, y, z;
            switch (viewPlane) {
                case 'xy':
                    x = point.x;
                    y = point.y;
                    z = 0;
                    break;
                case 'xz':
                    x = point.x;
                    y = 0;
                    z = point.z;
                    break;
                case 'yz':
                    x = 0;
                    y = point.y;
                    z = point.z;
                    break;
            }
            box.expandByPoint(new THREE.Vector3(x, y, z));
        });

        if (shapes) {
            shapes.forEach((shape) => {
                let x, y, z;
                switch (viewPlane) {
                    case 'xy':
                        x = shape.position.x;
                        y = shape.position.y;
                        z = 0;
                        break;
                    case 'xz':
                        x = shape.position.x;
                        y = 0;
                        z = shape.position.z;
                        break;
                    case 'yz':
                        x = 0;
                        y = shape.position.y;
                        z = shape.position.z;
                        break;
                }
                box.expandByPoint(new THREE.Vector3(x, y, z));
            });
        }

        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z);

        // Increase distance multiplier to ensure all models fit in view
        const distance = maxDim * 2.5;

        // Position camera directly in front of the scene center — no lookAt needed.
        // For the XY plane the camera sits on the +Z axis looking toward -Z.
        // Setting the quaternion to identity (0,0,0,1) guarantees a perfectly
        // face-on view with no angular drift from lookAt or controls round-trips.
        camera.up.set(0, 1, 0);
        camera.position.set(center.x, center.y, distance);
        camera.quaternion.set(0, 0, 0, 1); // identity = looking along -Z
        camera.updateMatrixWorld();

        // Adjust orthographic camera zoom to fit the scene
        if (camera instanceof THREE.OrthographicCamera && maxDim > 0) {
            const targetZoom = 100 / maxDim;
            camera.zoom = Math.max(0.5, Math.min(targetZoom, 50));
            // Zoom is px per world unit: cap it so a very large layout still fits the canvas.
            const { width, height } = getThree().size;
            if (width > 0 && height > 0) {
                const fitZoom = 0.9 * Math.min(width / (size.x || maxDim), height / (size.y || maxDim));
                camera.zoom = Math.min(camera.zoom, fitZoom);
            }
            camera.updateProjectionMatrix();
        }

        // Sync controls target so pan/zoom works from the right center point
        if (controls && 'target' in controls) {
            const mapControls = controls as { target: THREE.Vector3; update?: () => void };
            if (mapControls.target) {
                mapControls.target.set(center.x, center.y, 0);
                mapControls.update?.();
            }
        }

        // Re-force identity after controls.update() which calls lookAt internally
        camera.quaternion.set(0, 0, 0, 1);
        camera.updateMatrixWorld();

        // Reset the restore flag when auto-fitting
        hasRestoredCameraRef.current = false;

        // Notify that auto-fit completed
        if (shouldAutoFit && onAutoFitComplete) {
            requestAnimationFrame(() => {
                onAutoFitComplete?.();
            });
        }
    }, [points, shapes, camera, controls, viewPlane, cameraState, shouldAutoFit, onAutoFitComplete, cameraStateLoaded]);

    // Register a getter so Preview3D can read the exact camera state on demand
    // (e.g. when the user clicks "Ok" or switches view modes).
    useEffect(() => {
        if (!controls) return;

        const mapControls = controls as unknown as { target: THREE.Vector3 };
        if (!mapControls?.target) return;

        const getCurrentStateFn = (): CameraState2D | null => {
            return {
                position: [camera.position.x, camera.position.y, camera.position.z],
                zoom: camera instanceof THREE.OrthographicCamera ? camera.zoom : 1,
                target: [mapControls.target.x, mapControls.target.y, mapControls.target.z],
            };
        };

        if (onGetCurrentCameraStateRef.current) {
            onGetCurrentCameraStateRef.current(getCurrentStateFn);
        }
    }, [camera, controls]);

    // Optional: track camera state changes and notify parent via throttled callback.
    // This is only active when onCameraStateChange is provided.
    useEffect(() => {
        if (!onCameraStateChange || !controls) return;

        const mapControls = controls as unknown as { target: THREE.Vector3 };
        if (!mapControls?.target) return;

        let timeoutId: NodeJS.Timeout | null = null;
        const throttledUpdate = () => {
            if (timeoutId) return;
            timeoutId = setTimeout(() => {
                const state: CameraState2D = {
                    position: [camera.position.x, camera.position.y, camera.position.z],
                    zoom: camera instanceof THREE.OrthographicCamera ? camera.zoom : 1,
                    target: [mapControls.target.x, mapControls.target.y, mapControls.target.z],
                };
                const stateStr = JSON.stringify(state);
                const lastStr = JSON.stringify(lastCameraStateRef.current);
                if (stateStr !== lastStr) {
                    lastCameraStateRef.current = state;
                    onCameraStateChange(state);
                }
                timeoutId = null;
            }, 100);
        };

        const controlsObj = controls as unknown as {
            addEventListener?: (type: string, listener: () => void) => void;
            removeEventListener?: (type: string, listener: () => void) => void;
        };
        if (controlsObj.addEventListener) {
            controlsObj.addEventListener('change', throttledUpdate);
        }

        return () => {
            if (timeoutId) clearTimeout(timeoutId);
            if (controlsObj.removeEventListener) {
                controlsObj.removeEventListener('change', throttledUpdate);
            }
        };
    }, [camera, controls, onCameraStateChange]);

    // Enforce face-on orientation every frame.
    // MapControls.update() (called each frame for damping) internally calls lookAt()
    // which can introduce sub-degree angular drift through spherical→cartesian round-trips.
    useFrame(() => {
        if (viewPlane === 'xy') {
            camera.quaternion.set(0, 0, 0, 1);
        }
    });

    return (
        <>
            <ClickHandler2D points={points} onPointClick={onPointClick} pointSize={pointSize} viewPlane={viewPlane} />
            <HoverHandler2D points={points} onPointHover={onPointHover} pointSize={pointSize} viewPlane={viewPlane} />
            <ambientLight intensity={0.7} />
            <directionalLight position={[10, 10, 5]} intensity={0.5} />

            {/* Background image from layout settings — render whenever the layout names a
                background image and we have any way to resolve it (zip blob or show-file). */}
            {layoutSettings?.backgroundImage && (assetResolver || frameServerUrl) && (
                <BackgroundImage2D
                    layoutSettings={layoutSettings}
                    assetResolver={assetResolver ?? createShowFileResolver(frameServerUrl)}
                    backgroundBrightnessOverride={backgroundBrightness}
                    brightnessMultiplier={brightnessMultiplier}
                />
            )}

            {shapes?.map((shape) => (
                <Shape2DMesh
                    key={shape.id}
                    shape={shape}
                    isSelected={selectedIds?.has(shape.id) ?? false}
                    isHovered={hoveredId === shape.id}
                    viewPlane={viewPlane}
                    onClick={onPointClick || (() => {})}
                    onHover={onPointHover || (() => {})}
                />
            ))}

            <Optimized2DPointCloud
                points={points}
                liveData={liveData}
                selectedIds={selectedIds}
                hoveredId={hoveredId}
                pointSize={pointSize}
                viewPlane={viewPlane}
                selectedModelNames={selectedModelNames}
                selectionStrength={selectionStrength}
                modelMetadata={modelMetadata}
                pixelSizeMultiplier={pixelSizeMultiplier}
            />

            {movingHeadFixtures && movingHeadFixtures.length > 0 && (
                <MovingHeadMarkers2D fixtures={movingHeadFixtures} liveData={liveData} viewPlane={viewPlane} />
            )}

            {/* Objects injected through /api/ezp/objects; world X/Y only, so not for the side planes */}
            {viewPlane === 'xy' && (
                <SceneObjectsLayer mode="2d" frameServerUrl={frameServerUrl} assetResolver={assetResolver} />
            )}
        </>
    );
}

export const Viewer2D: React.FC<Viewer2DProps> = ({
    points,
    shapes,
    liveData,
    selectedIds,
    hoveredId,
    onPointClick,
    onPointHover,
    viewPlane = 'xy',
    pointSize = 3.0,
    selectedModelNames,
    selectionStrength,
    modelMetadata,
    layoutSettings,
    frameServerUrl,
    assetResolver,
    movingHeadFixtures,
    backgroundBrightness,
    brightnessMultiplier = 100,
    pixelSizeMultiplier = 1.0,
    cameraState,
    onCameraStateChange,
    shouldAutoFit,
    onAutoFitComplete,
    cameraStateLoaded = true,
    onGetCurrentCameraState,
    fillContainer = false,
    renderOnDemand = false,
    glAttributes,
    onRenderHandle,
}) => {
    const [error, setError] = useState<string | null>(null);

    // Show empty state if no points
    if (!points || points.length === 0) {
        return (
            <Box
                sx={{
                    width: '100%',
                    height: '100%',
                    minHeight: fillContainer ? 0 : 600,
                    position: 'relative',
                    backgroundColor: '#191919',
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                    flexDirection: 'column',
                    gap: 2,
                    p: 3,
                }}
            >
                <Typography
                    variant="h6"
                    color="text.secondary"
                    sx={{ textAlign: 'center', color: 'rgba(255, 255, 255, 0.7)' }}
                >
                    No layout in the selected show folder.
                </Typography>
            </Box>
        );
    }

    return (
        <Box
            sx={{
                width: '100%',
                height: '100%',
                minHeight: fillContainer ? 0 : 600,
                position: 'relative',
                backgroundColor: '#191919',
            }}
        >
            {/* Control hints overlay */}
            {!error && (
                <ControlHints>
                    <Typography
                        variant="caption"
                        sx={{ fontWeight: 600, color: 'white', textShadow: '0 1px 2px rgba(0,0,0,0.8)' }}
                    >
                        Controls:
                    </Typography>
                    <Typography
                        variant="caption"
                        sx={{ color: 'rgba(255, 255, 255, 0.95)', textShadow: '0 1px 2px rgba(0,0,0,0.8)' }}
                    >
                        🖱️ Left drag: Pan
                    </Typography>
                    <Typography
                        variant="caption"
                        sx={{ color: 'rgba(255, 255, 255, 0.95)', textShadow: '0 1px 2px rgba(0,0,0,0.8)' }}
                    >
                        🖱️ Middle drag: Pan
                    </Typography>
                    <Typography
                        variant="caption"
                        sx={{ color: 'rgba(255, 255, 255, 0.95)', textShadow: '0 1px 2px rgba(0,0,0,0.8)' }}
                    >
                        🖱️ Right drag / Scroll: Zoom
                    </Typography>
                </ControlHints>
            )}
            {error ? (
                <Box
                    sx={{
                        display: 'flex',
                        justifyContent: 'center',
                        alignItems: 'center',
                        height: '100%',
                        color: 'error.main',
                        p: 2,
                    }}
                >
                    <Typography variant="body2">Error rendering 2D view: {error}</Typography>
                </Box>
            ) : (
                <Box
                    sx={{
                        position: 'relative',
                        width: '100%',
                        height: '100%',
                        zIndex: 1,
                    }}
                >
                    <Canvas
                        frameloop={renderOnDemand ? 'never' : 'always'}
                        onCreated={({ gl }) => {
                            gl.setClearColor('#191919', 1);
                            // Check if WebGL context was created successfully
                            if (!gl.getContext()) {
                                setError('Failed to create WebGL context');
                            }
                        }}
                        gl={glAttributes ?? PREVIEW_GL_CANDIDATES[0]}
                        style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: '100%',
                            height: '100%',
                        }}
                    >
                        <OrthographicCamera makeDefault position={[0, 0, 10]} zoom={0.5} near={0.1} far={50000} />
                        <MapControls
                            makeDefault
                            key={`controls-${viewPlane}`}
                            enableDamping
                            dampingFactor={0.35}
                            enableRotate={false}
                            enablePan={true}
                            enableZoom={true}
                            zoomToCursor={true}
                            panSpeed={1.0}
                            zoomSpeed={1.0}
                            screenSpacePanning={true}
                            mouseButtons={{
                                LEFT: THREE.MOUSE.PAN,
                                // Middle also pans, for consistency with the 3D view and xLights.
                                MIDDLE: THREE.MOUSE.PAN,
                                // Right dollies (zoom) so a plain 2-button, no-wheel mouse can still
                                // zoom — pan is already covered by left + middle.
                                RIGHT: THREE.MOUSE.DOLLY,
                            }}
                        />
                        <Scene2DContent
                            points={points}
                            shapes={shapes}
                            liveData={liveData}
                            selectedIds={selectedIds}
                            hoveredId={hoveredId}
                            onPointClick={onPointClick}
                            onPointHover={onPointHover}
                            viewPlane={viewPlane}
                            pointSize={pointSize}
                            selectedModelNames={selectedModelNames}
                            selectionStrength={selectionStrength}
                            modelMetadata={modelMetadata}
                            layoutSettings={layoutSettings}
                            frameServerUrl={frameServerUrl}
                            assetResolver={assetResolver}
                            movingHeadFixtures={movingHeadFixtures}
                            backgroundBrightness={backgroundBrightness}
                            brightnessMultiplier={brightnessMultiplier}
                            pixelSizeMultiplier={pixelSizeMultiplier}
                            cameraState={cameraState}
                            onCameraStateChange={onCameraStateChange}
                            shouldAutoFit={shouldAutoFit}
                            onAutoFitComplete={onAutoFitComplete}
                            cameraStateLoaded={cameraStateLoaded}
                            onGetCurrentCameraState={onGetCurrentCameraState}
                        />
                        <RenderBridge onRegister={onRenderHandle} />
                    </Canvas>
                </Box>
            )}
        </Box>
    );
};
