// Places where the director can film: a map, a camera view looking at open ground, and the
// size a Mii should have there (in that game's units). The director poses the Miis on the
// ground seen a bit below the middle of the view, then plans its shots around them.
// More spots can be saved from the panel ("📌 Garder"); they live in the browser.

export interface MapSpot {
    id: string;
    title: string;
    // noclip scene id, as after the # in the address.
    scene: string;
    tags: string[];
    // Camera world matrix (16 numbers), as viewer.camera.worldMatrix.
    camera?: number[];
    fovY?: number;
    // Height of a Mii in this game's units; guessed from the view when left out.
    miiSize?: number;
}

export const BUILTIN_SPOTS: MapSpot[] = [
];
