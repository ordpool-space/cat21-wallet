import { installStacksSwitchOff } from './stacks-switched-off';

/**
 * Imported for its side effect as the first import of the popup and the
 * service worker entry, so the guard is in place before any other module of
 * either bundle is evaluated (ES modules run in import order).
 */
installStacksSwitchOff();
