/**
 * Builds the options page's DOM from the real `src/options.html` and the partials it includes, so a test fails when
 * an element id in the markup and in the code drift apart. (Imported `.html` files are their text.)
 */
import OPTIONS_PAGE from '../../src/options.html';
import FORMS from '../../src/html/options-forms.html';
import HELP from '../../src/html/options-help.html';
import ABOUT from '../../src/html/about.html';

const PARTIALS: Record<string, string> = {
  'options-forms.html': FORMS,
  'options-help.html': HELP,
  'about.html': ABOUT,
};

/** Replaces the document body with the options page body, with its `<include>` tags resolved. */
export function loadOptionsDom(): void {
  const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(OPTIONS_PAGE)?.[1] ?? '';
  document.body.innerHTML = body.replace(
    /<include src="src\/html\/([\w-]+\.html)"><\/include>/g,
    (_match, file: string) => PARTIALS[file] ?? '',
  );
}
