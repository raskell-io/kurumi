/** What the buttons in the first steps and the guide do. Kept apart from `guide.ts`, which is plain data. */

import { goto } from '$app/navigation';
import { addMemoryObject } from '$lib/db';
import { showNewNoteSnackbar, triggerMeetingCapture, triggerSearch, triggerVoiceCapture } from '$lib/stores/snackbar';
import { deviceDialog } from '$lib/sync/devices';
import type { GuideAction } from './guide';

export function runGuideAction(action: GuideAction): void {
	switch (action) {
		case 'new-note':
			goto(`/memory/${addMemoryObject().id}`);
			showNewNoteSnackbar.set(true);
			break;
		case 'voice':
			triggerVoiceCapture.set(true);
			break;
		case 'meeting':
			triggerMeetingCapture.set(true);
			break;
		case 'search':
			triggerSearch.set(true);
			break;
		case 'daily':
			goto('/daily');
			break;
		case 'add-device':
			deviceDialog.set('add');
			break;
		case 'connect-device':
			deviceDialog.set('connect');
			break;
		case 'export':
			goto('/settings/data');
			break;
		case 'study':
			goto('/study');
			break;
		case 'sync':
			goto('/settings/sync');
			break;
		case 'org-chart':
			goto('/people/chart');
			break;
		case 'ai':
			goto('/settings/local-ai');
			break;
	}
}
