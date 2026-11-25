/**
 * Clicking an image in the editor opens it in the full-screen viewer
 * (ImageViewer.svelte), with the note's other images one ← / → away, and
 * Crop for the one shown.
 */

import { $prose } from '@milkdown/kit/utils';
import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import { openImageFromContainer, isViewable } from '$lib/stores/imageViewer';
import { canCropIn, cropImage, setImageWidth } from './imageTools';

export const imageClickPlugin = $prose(
	() =>
		new Plugin({
			key: new PluginKey('image-click'),
			props: {
				handleClickOn(view, _pos, node, _nodePos, event, direct) {
					if (!direct || node.type.name !== 'image') return false;
					const img = event.target as HTMLElement;
					if (!(img instanceof HTMLImageElement) || !isViewable(img)) return false;
					// The viewer offers Crop too: the way to it on a touch screen, and for
					// whoever clicks a picture to do something with it.
					openImageFromContainer(
						view.dom,
						img,
						canCropIn(view) ? (image) => void cropImage(view, image) : undefined,
						view.editable ? (image, width) => setImageWidth(view, image, width) : undefined
					);
					return true;
				}
			}
		})
);
