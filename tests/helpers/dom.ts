/**
 * Builds the new tab page's DOM from the real partials, so a test fails when class names in the markup and in the
 * code drift apart. (Imported `.html` files are their text: tests/helpers/textTransform.cjs.)
 */
import LINE_TEMPLATE from '../../src/html/newtab-template.html';
import GROUP_TEMPLATE from '../../src/html/newtab-group-template.html';
import DIALOG_TEMPLATES from '../../src/html/dialog-templates.html';
import HELP from '../../src/html/newtab-help.html';
import ABOUT from '../../src/html/about.html';
import SHORTCUTS from '../../src/html/newtab-a11y.html';

/** Puts the line, group and dialog templates, the Help, About and Shortcuts popups and an empty `#tabs-container` into the document; returns the container. */
export function loadPageDom(extraHtml = ''): HTMLDivElement {
  document.body.innerHTML = `${LINE_TEMPLATE}${GROUP_TEMPLATE}${DIALOG_TEMPLATES}${HELP}${ABOUT}${SHORTCUTS}<div id="tabs-container"></div>${extraHtml}`;
  return document.getElementById('tabs-container') as HTMLDivElement;
}
