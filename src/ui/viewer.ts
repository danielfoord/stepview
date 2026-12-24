// The 3D view.

import { viewColors } from "../theme";
import { Viewer } from "../viewer";
import { $ } from "./dom";

export const viewer = new Viewer($("#viewport"), viewColors());
