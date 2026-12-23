/* HACK -- Cat21: sets the debug tools on the page. The test builds alone have
   this file, as the second part of the `index` entry (webpack.config.base.js). */
import { setDebugOnGlobal } from './debug';

setDebugOnGlobal();
