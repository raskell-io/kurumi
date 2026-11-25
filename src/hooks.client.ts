import { installDesktopShims } from '$lib/desktop';
import { watchErrors } from '$lib/recent-errors';

// Before the app starts: sync and imports check for showDirectoryPicker.
installDesktopShims();

// From the first moment: errors are noted (in memory) for "Report a problem".
watchErrors();
