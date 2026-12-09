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

// Mario Kart Wii: the start line of each track, looking down the road (noclip's default view).
const MKWII_MII = 90;

export const BUILTIN_SPOTS: MapSpot[] = [
    { id: 'mkwii/farm_course', title: 'Moo Moo Meadows (prairie, ferme)', scene: 'mkwii/farm_course', miiSize: MKWII_MII,
      tags: ['campagne', 'ferme', 'prairie', 'vaches', 'soleil', 'course', 'calme'],
      camera: [0.999,-0.001,-0.041,0,-0.004,0.994,-0.111,0,0.041,0.112,0.993,0,1387.861,855.872,-2855.197,1] },
    { id: 'mkwii/shopping_course', title: 'Coconut Mall (centre commercial)', scene: 'mkwii/shopping_course', miiSize: MKWII_MII,
      tags: ['magasin', 'shopping', 'centre commercial', 'palmiers', 'ville', 'course'],
      camera: [0.986,0,0.169,0,-0.014,0.997,0.08,0,-0.17,-0.081,0.982,0,-1680.118,152.876,1650.136,1] },
    { id: 'mkwii/old_peach_gc', title: 'Peach Beach (plage)', scene: 'mkwii/old_peach_gc', miiSize: MKWII_MII,
      tags: ['plage', 'mer', 'vacances', 'ete', 'soleil', 'palmiers', 'course'],
      camera: [0.96,0,-0.281,0,-0.022,0.997,-0.074,0,0.281,0.078,0.957,0,-1017.59,1472.812,165.131,1] },
    { id: 'mkwii/old_garden_ds', title: 'Peach Gardens (jardin du château)', scene: 'mkwii/old_garden_ds', miiSize: MKWII_MII,
      tags: ['jardin', 'chateau', 'fleurs', 'parc', 'calme', 'riche'],
      camera: [0.913,0,-0.408,0,-0.092,0.974,-0.206,0,0.399,0.226,0.889,0,212.917,1696.45,2922.356,1] },
    { id: 'mkwii/old_town_ds', title: 'Delfino Square (place de village)', scene: 'mkwii/old_town_ds', miiSize: MKWII_MII,
      tags: ['ville', 'village', 'place', 'rue', 'italie', 'course'],
      camera: [0.991,-0.004,-0.134,0,-0.007,0.996,-0.085,0,0.134,0.085,0.987,0,-2991.482,558.181,1772.39,1] },
    { id: 'mkwii/treehouse_course', title: 'Maple Treeway (forêt d\'automne)', scene: 'mkwii/treehouse_course', miiSize: MKWII_MII,
      tags: ['foret', 'automne', 'arbres', 'nature', 'mystere', 'course'],
      camera: [0.987,-0.002,0.158,0,0.021,0.993,-0.117,0,-0.157,0.119,0.98,0,947.476,1034.146,-2163.784,1] },
    { id: 'mkwii/boardcross_course', title: 'DK Summit (montagne enneigée)', scene: 'mkwii/boardcross_course', miiSize: MKWII_MII,
      tags: ['neige', 'hiver', 'montagne', 'ski', 'froid', 'noel', 'course'],
      camera: [-0.123,0.002,0.992,0,0.096,0.995,0.01,0,-0.988,0.097,-0.123,0,-224.205,101.609,-64.564,1] },
    { id: 'mkwii/senior_course', title: 'Daisy Circuit (coucher de soleil)', scene: 'mkwii/senior_course', miiSize: MKWII_MII,
      tags: ['coucher de soleil', 'soir', 'romantique', 'ville', 'mer', 'riche', 'course'],
      camera: [0.276,0,-0.961,0,-0.154,0.987,-0.044,0,0.95,0.16,0.27,0,794.15,247.501,1221.453,1] },
    { id: 'mkwii/beginner_course', title: 'Luigi Circuit (ligne de départ)', scene: 'mkwii/beginner_course', miiSize: MKWII_MII,
      tags: ['course', 'depart', 'circuit', 'soleil', 'classique'],
      camera: [0.997,0,0.077,0,0.007,0.996,-0.085,0,-0.076,0.085,0.993,0,-2134.43,124.141,3199.96,1] },
];
