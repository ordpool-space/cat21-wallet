import { installServerGuard } from './server-guard';

/**
 * Imported for its side effect as the first import of the pages and the
 * service worker entry, so the guard is in place before any other module of
 * either bundle is evaluated (ES modules run in import order).
 */
installServerGuard();
