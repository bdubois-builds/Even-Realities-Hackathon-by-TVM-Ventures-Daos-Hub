// Pixel layout of the 576×288 G2 canvas, shared so the backend can fit titles
// to exactly the width the glasses will render. Line height is 27 px (firmware).

export const SCREEN_W = 576
export const SCREEN_H = 288
export const LINE_H = 27

// Single-line text boxes: inner height must be ≥ 27 px or the firmware shows a scrollbar.
export const PAD = 4
export const CHIP_W = 92

/** Text container geometry (outer). */
export const TITLE_BOX = { x: 0, y: 2, w: SCREEN_W - CHIP_W - 4, h: 36 }
export const CHIP_BOX = { x: SCREEN_W - CHIP_W, y: 2, w: CHIP_W - 4, h: 34 }
export const FACT_BOX = { x: 0, y: 196, w: SCREEN_W, h: 36 }
export const FOOT_BOX = { x: 0, y: 250, w: SCREEN_W, h: 36 }

/** Image containers (max 288×144 each on G2). */
export const HERO_BOX = { x: 0, y: 44, w: 288, h: 144 }
export const CURVE_BOX = { x: 288, y: 44, w: 288, h: 144 }

/** Inner width available to the title text after padding. */
export const TITLE_MAX_PX = TITLE_BOX.w - 2 * PAD
export const FACT_MAX_PX = FACT_BOX.w - 2 * PAD
export const FULL_MAX_PX = SCREEN_W - 2 * PAD
