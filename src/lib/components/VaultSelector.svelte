<script lang="ts">
	import { autofocus } from '$lib/actions/autofocus';
	import { fadeOut, popOut } from '$lib/motion';
	import { portal } from '$lib/actions/portal';
	import { dialog, menu } from '$lib/actions/overlay';
	import { vaults, currentVault, currentVaultId, setCurrentVault, addVault, updateVault, deleteVault, vaultContents, moveVault, docVaults, memoryObjects, folders } from '$lib/db';
	import { goto } from '$app/navigation';
	import { t } from '$lib/i18n';
	import { searchIcons, getIconById } from '$lib/icons/vault-icons';
	import { imageToIconDataUrl } from '$lib/utils/image';
	import type { Vault } from '$lib/db/types';
	import VaultIcon from './VaultIcon.svelte';
	import { ChevronDown, Plus, Pencil, Check, X, Search, Archive, Trash2, AlertTriangle, Upload, Link2, ArrowUp, ArrowDown } from 'lucide-svelte';
	import LinkedVaultDialog from './LinkedVaultDialog.svelte';
	import { linkedProblem } from '$lib/linked/backend';
	import { getLinkedVault } from '$lib/linked/config';
	import type { LinkedVaultConfig } from '$lib/linked/types';

	let showDropdown = $state(false);
	let showCreateModal = $state(false);
	let showEditModal = $state(false);
	let editingVault = $state<Vault | null>(null);
	let showDeleteConfirm = $state(false);
	let deleteConfirmName = $state('');
	let deleteError = $state<string | null>(null);
	// Linked folders ($lib/linked) have their own dialog: `true` links a new one.
	let linkedDialog = $state<LinkedVaultConfig | true | null>(null);

	// Form state (shared between create and edit)
	let formName = $state('');
	let formIconId = $state<string | null>(null);
	let formIconImage = $state<string | null>(null);
	let iconUploadError = $state<string | null>(null);
	let iconFileInput: HTMLInputElement | undefined = $state();
	let iconSearchQuery = $state('');
	let showIconPicker = $state(false);

	let triggerButton: HTMLButtonElement | undefined = $state();
	let iconPickerButton: HTMLButtonElement | undefined = $state();

	let filteredIcons = $derived(searchIcons(iconSearchQuery));
	let selectedIcon = $derived(formIconId ? getIconById(formIconId) : null);

	function selectVault(vaultId: string) {
		setCurrentVault(vaultId);
		showDropdown = false;
		goto('/');
	}

	function openCreateModal() {
		resetForm();
		showDropdown = false;
		showCreateModal = true;
	}

	function openLinkDialog() {
		showDropdown = false;
		showCreateModal = false;
		linkedDialog = true;
	}

	function openEditModal(vault: Vault, event: MouseEvent) {
		event.stopPropagation();
		if (vault.kind === 'linked') {
			showDropdown = false;
			linkedDialog = getLinkedVault(vault.id) ?? null;
			return;
		}
		resetForm();
		formName = vault.name;
		formIconId = vault.icon || null;
		formIconImage = vault.iconImage || null;
		iconSearchQuery = '';
		editingVault = vault;
		showDropdown = false;
		showEditModal = true;
	}

	function handleCreateVault() {
		if (formName.trim()) {
			const vault = addVault(
				formName.trim(),
				formIconId || undefined,
				formIconImage || undefined
			);
			setCurrentVault(vault.id);
			resetForm();
			showCreateModal = false;
			goto('/');
		}
	}

	function handleUpdateVault() {
		if (editingVault && formName.trim()) {
			updateVault(editingVault.id, {
				name: formName.trim(),
				icon: formIconId,
				iconImage: formIconImage
			});
			resetForm();
			showEditModal = false;
			editingVault = null;
		}
	}

	// What deleting the vault being edited would take, or what's in the way
	// (recounted as notes come and go while the dialog is open).
	let deleting = $derived.by(() => {
		void $memoryObjects;
		void $folders;
		void $vaults;
		return editingVault ? vaultContents(editingVault.id) : null;
	});
	let deletable = $derived(!!deleting && !deleting.last && deleting.notes === 0 && deleting.folders === 0);

	// Arranging vaults: drag a row in the menu, or Move up / Move down in
	// Edit vault (touch screens, keyboards). Linked folders are this
	// device's own and stay below.
	let draggedVault = $state<string | null>(null);
	let dropTarget = $state<string | null>(null);
	let editingPlace = $derived(editingVault ? $docVaults.findIndex((v) => v.id === editingVault!.id) : -1);

	function dropVaultOn(targetId: string) {
		const to = $docVaults.findIndex((v) => v.id === targetId);
		if (draggedVault && draggedVault !== targetId && to >= 0) moveVault(draggedVault, to);
		draggedVault = dropTarget = null;
	}

	function handleDeleteVault() {
		if (!editingVault) return;

		// Verify name matches
		if (deleteConfirmName.trim() !== editingVault.name) {
			deleteError = $t('Vault name does not match');
			return;
		}

		const result = deleteVault(editingVault.id);
		if (result.success) {
			resetForm();
			showEditModal = false;
			editingVault = null;
			goto('/');
		} else {
			deleteError = result.error || $t('Failed to delete vault');
		}
	}

	function resetForm() {
		formName = '';
		formIconId = null;
		formIconImage = null;
		iconUploadError = null;
		iconSearchQuery = '';
		showIconPicker = false;
		showDeleteConfirm = false;
		deleteConfirmName = '';
		deleteError = null;
	}

	function closeModals() {
		showCreateModal = false;
		showEditModal = false;
		editingVault = null;
		resetForm();
	}

	function selectIcon(iconId: string) {
		formIconId = iconId;
		showIconPicker = false;
		iconSearchQuery = '';
	}

	function clearIcon() {
		formIconId = null;
		iconSearchQuery = '';
	}

	async function handleIconUpload(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = ''; // allow re-picking the same file
		if (!file) return;
		iconUploadError = null;
		try {
			formIconImage = await imageToIconDataUrl(file);
		} catch {
			iconUploadError = $t("Couldn't read that image. Try a PNG, JPEG, WebP or SVG.");
		}
	}

	// ⌘K "Link a folder as a vault" (CommandPalette).
	$effect(() => {
		window.addEventListener('kurumi-link-folder', openLinkDialog);
		return () => window.removeEventListener('kurumi-link-folder', openLinkDialog);
	});

</script>

<div class="relative">
	<!-- Trigger Button -->
	<button
		bind:this={triggerButton}
		onclick={() => (showDropdown = !showDropdown)}
		aria-haspopup="menu"
		aria-expanded={showDropdown}
		class="flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-[var(--color-hover)]"
	>
		{#if $currentVault?.icon || $currentVault?.iconImage}
			<VaultIcon vault={$currentVault} class="h-4 w-4 text-[var(--color-accent)]" />
		{:else if $currentVault?.kind === 'linked'}
			<span title={$t('Linked folder')}><Link2 class="h-3.5 w-3.5 shrink-0 text-[var(--color-accent)]" aria-label={$t('Linked folder')} /></span>
		{/if}
		<span class="truncate text-sm font-semibold text-[var(--color-text)]">
			{$currentVault?.name || $t('Select Vault')}
		</span>
		<ChevronDown
			class="h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)] transition-transform {showDropdown ? 'rotate-180' : ''}"
		/>
	</button>

	<!-- Dropdown Menu -->
	{#if showDropdown}
		<div
			class="k-menu absolute left-0 top-full z-50 mt-1 w-60"
			style="--pop-origin: top left"
			role="menu"
			aria-label={$t('Vaults')}
			use:menu={{ onClose: () => (showDropdown = false), inside: [triggerButton] }}
			out:popOut
		>
			<div class="k-menu-label">{$t('Vaults')}</div>
			<div class="max-h-[300px] overflow-y-auto">
				{#each $vaults as vault (vault.id)}
					{@const isCurrent = vault.id === $currentVaultId}
					{@const arrangeable = vault.kind !== 'linked' && $docVaults.length > 1}
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<div
						class="group k-menu-item !p-0"
						class:vault-current={isCurrent}
						class:vault-drop={dropTarget === vault.id && draggedVault !== vault.id}
						class:opacity-50={draggedVault === vault.id}
						data-vault-row={vault.name}
						draggable={arrangeable}
						ondragstart={(e) => {
							draggedVault = vault.id;
							e.dataTransfer?.setData('text/plain', vault.name);
							if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
						}}
						ondragover={(e) => {
							if (!draggedVault || !arrangeable) return;
							e.preventDefault();
							dropTarget = vault.id;
						}}
						ondrop={(e) => {
							e.preventDefault();
							if (arrangeable) dropVaultOn(vault.id);
						}}
						ondragend={() => (draggedVault = dropTarget = null)}
					>
						<button
							onclick={() => selectVault(vault.id)}
							class="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2 text-left"
							role="menuitemradio"
							aria-checked={isCurrent}
						>
							<VaultIcon
								{vault}
								class="h-4 w-4 {isCurrent && (vault.icon || vault.iconImage) ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}"
							/>
							<span class="flex-1 truncate">{vault.name}</span>
							{#if vault.kind === 'linked'}
								{#if $linkedProblem?.vaultId === vault.id}
									<span class="shrink-0 text-xs text-[var(--color-danger)]">{$linkedProblem.kind === 'missing' ? $t('Folder not found') : $t("Can't be read")}</span>
								{:else}
									<span class="flex shrink-0 items-center gap-1 text-xs text-[var(--color-text-faint)]" title={$t('Linked folder: notes are read from a folder on this computer')}><Link2 class="h-3 w-3" /> {$t('Linked')}</span>
								{/if}
							{/if}
						</button>
						<button
							onclick={(e) => openEditModal(vault, e)}
							class="k-icon-btn !h-6 !w-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
							role="menuitem"
							title={$t('Edit vault')}
							aria-label={$t('Edit vault {name}', { name: vault.name })}
						>
							<Pencil class="h-3.5 w-3.5" />
						</button>
						<span class="flex w-6 shrink-0 justify-center pr-1">
							{#if isCurrent}
								<Check class="h-4 w-4 text-[var(--color-accent)]" />
							{/if}
						</span>
					</div>
				{/each}
			</div>

			<div class="k-menu-sep"></div>
			{#if $currentVault}
				<button
					onclick={(e) => openEditModal($currentVault, e)}
					class="k-menu-item text-[var(--color-text-muted)]"
					role="menuitem"
				>
					<Pencil class="h-4 w-4" />
					<span class="truncate">{$t('Edit “{name}”…', { name: $currentVault.name })}</span>
				</button>
			{/if}
			<button onclick={openCreateModal} class="k-menu-item text-[var(--color-text-muted)]" role="menuitem">
				<Plus class="h-4 w-4" />
				<span>{$t('New vault')}</span>
			</button>
			<button onclick={openLinkDialog} class="k-menu-item text-[var(--color-text-muted)]" role="menuitem">
				<Link2 class="h-4 w-4" />
				<span>{$t('Link a folder…')}</span>
			</button>
		</div>
	{/if}
</div>

<!-- Create/Edit Vault Modal -->
{#if showCreateModal || showEditModal}
	<!-- Escape and the keyboard: the dialog action on the panel ($lib/actions/overlay) -->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<div
		use:portal
		class="k-dialog-backdrop" out:fadeOut|global
		onclick={closeModals}
		role="dialog"
		aria-modal="true"
		aria-labelledby="vault-dialog-title"
		tabindex="-1"
	>
		<!-- svelte-ignore a11y_click_events_have_key_events -->
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div
			class="k-dialog !overflow-visible p-5"
			use:dialog={{ onClose: closeModals }}
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => e.stopPropagation()}
			role="document"
		>
			<h2 id="vault-dialog-title" class="mb-4 text-base font-semibold text-[var(--color-text)]">
				{showEditModal ? $t('Edit vault') : $t('New vault')}
			</h2>

			{#if showCreateModal}
				<!-- One sentence, so it can be translated whole; its link opens the dialog for linking a folder. -->
				<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
				<p
					class="-mt-2 mb-4 text-sm text-[var(--color-text-muted)] [&_a]:text-[var(--color-accent)] hover:[&_a]:underline"
					onclick={(e) => {
						if (!(e.target as HTMLElement).closest('a')) return;
						e.preventDefault();
						openLinkDialog();
					}}
				>
					{@html $t.html('A vault kept by Kurumi. Already have a folder of Markdown notes? <a href="/settings">Link a folder</a> instead.')}
				</p>
			{/if}

			<div class="space-y-4">
				<div>
					<label for="vault-name" class="k-label">{$t('Name')}</label>
					<input
						id="vault-name"
						type="text"
						bind:value={formName}
						placeholder={$t('My Vault')}
						class="k-input"
						use:autofocus
						onkeydown={(e) => e.key === 'Enter' && !showIconPicker && (showEditModal ? handleUpdateVault() : handleCreateVault())}
					/>
				</div>

				<div>
					<span class="k-label">{$t('Logo')} <span class="font-normal text-[var(--color-text-faint)]">{$t('(optional)')}</span></span>
					<div class="flex items-center gap-3">
						<div
							class="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] text-[var(--color-text-faint)]"
						>
							<VaultIcon vault={{ iconImage: formIconImage ?? undefined, icon: formIconId ?? undefined }} class="h-7 w-7" />
						</div>
						<!-- A label around the input, not a button that clicks a hidden one:
						     some browsers (privacy browsers, in-app web views) don't open the
						     file dialog for a scripted click on an input that isn't rendered. -->
						<label class="k-btn k-btn-ghost k-btn-sm upload-label">
							<Upload class="h-3.5 w-3.5" />
							{formIconImage ? $t('Replace image') : $t('Upload image')}
							<input
								bind:this={iconFileInput}
								type="file"
								accept="image/*"
								class="sr-only"
								onchange={handleIconUpload}
							/>
						</label>
						{#if formIconImage}
							<button type="button" class="k-btn k-btn-ghost k-btn-sm" onclick={() => (formIconImage = null)}>
								<X class="h-3.5 w-3.5" />
								{$t('Remove')}
							</button>
						{/if}
					</div>
					{#if iconUploadError}
						<p class="mt-1.5 text-xs text-[var(--color-danger)]">{iconUploadError}</p>
					{:else}
						<p class="mt-1.5 text-xs text-[var(--color-text-faint)]">
							{$t('Square images work best. An uploaded logo is used instead of the icon below.')}
						</p>
					{/if}
				</div>

				<div>
					<span class="k-label">{$t('Icon')} <span class="font-normal text-[var(--color-text-faint)]">{$t('(optional)')}</span></span>
					<div class="relative">
						<button
							type="button"
							bind:this={iconPickerButton}
							onclick={() => (showIconPicker = !showIconPicker)}
							class="k-input flex items-center gap-2 text-left hover:bg-[var(--color-hover)]"
							aria-expanded={showIconPicker}
						>
							{#if selectedIcon}
								<svg
									xmlns="http://www.w3.org/2000/svg"
									class="h-4 w-4 text-[var(--color-accent)]"
									viewBox="0 0 20 20"
									fill="currentColor"
								>
									<path fill-rule="evenodd" d={selectedIcon.path} clip-rule="evenodd" />
								</svg>
								<span class="flex-1 text-[var(--color-text)]">{selectedIcon.name}</span>
								<!-- svelte-ignore a11y_click_events_have_key_events -->
								<!-- svelte-ignore a11y_no_static_element_interactions -->
								<span
									role="button"
									tabindex="0"
									aria-label={$t('Clear icon')}
									onclick={(e) => {
										e.stopPropagation();
										clearIcon();
									}}
									class="rounded p-0.5 text-[var(--color-text-muted)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]"
								>
									<X class="h-3.5 w-3.5" />
								</span>
							{:else}
								<Archive class="h-4 w-4 text-[var(--color-text-faint)]" />
								<span class="flex-1 text-[var(--color-text-faint)]">{$t('Choose an icon…')}</span>
							{/if}
							<ChevronDown
								class="h-4 w-4 text-[var(--color-text-faint)] transition-transform {showIconPicker ? 'rotate-180' : ''}"
							/>
						</button>

						{#if showIconPicker}
							<div
								class="k-menu absolute left-0 right-0 top-full z-10 mt-1 !p-0"
								use:menu={{ onClose: () => (showIconPicker = false), inside: [iconPickerButton] }}
							>
								<!-- Search Input -->
								<div class="flex items-center gap-2 border-b border-[var(--color-border)] px-3 py-2">
									<Search class="h-4 w-4 text-[var(--color-text-faint)]" />
									<input
										type="text"
										bind:value={iconSearchQuery}
										placeholder={$t('Search icons…')}
										aria-label={$t('Search icons')}
										class="flex-1 bg-transparent text-sm text-[var(--color-text)] placeholder-[var(--color-text-faint)] outline-none"
									/>
								</div>

								<!-- Icon Grid -->
								<div class="max-h-[200px] overflow-y-auto p-1.5">
									{#if filteredIcons.length === 0}
										<div class="py-4 text-center text-sm text-[var(--color-text-muted)]">
											{$t('No icons found')}
										</div>
									{:else}
										<div class="grid grid-cols-6 gap-0.5">
											{#each filteredIcons as icon (icon.id)}
												<button
													type="button"
													onclick={() => selectIcon(icon.id)}
													class="flex items-center justify-center rounded-md p-2 hover:bg-[var(--color-hover)] {formIconId === icon.id ? 'bg-[var(--color-accent-soft)] text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}"
													title={icon.name}
													aria-label={icon.name}
													aria-pressed={formIconId === icon.id}
												>
													<svg
														xmlns="http://www.w3.org/2000/svg"
														class="h-4 w-4"
														viewBox="0 0 20 20"
														fill="currentColor"
													>
														<path fill-rule="evenodd" d={icon.path} clip-rule="evenodd" />
													</svg>
												</button>
											{/each}
										</div>
									{/if}
								</div>
							</div>
						{/if}
					</div>
				</div>
			</div>

			{#if showEditModal && editingVault && editingPlace >= 0 && $docVaults.length > 1}
				<div class="mt-4 flex items-center gap-2">
					<span class="k-label !mb-0 flex-1">
						{$t('Place in the vault menu')}
						<span class="font-normal text-[var(--color-text-faint)]">{$t('({place} of {total}; rows can also be dragged there)', { place: editingPlace + 1, total: $docVaults.length })}</span>
					</span>
					<button type="button" class="k-btn k-btn-sm" disabled={editingPlace === 0} onclick={() => moveVault(editingVault!.id, editingPlace - 1)}>
						<ArrowUp class="h-3.5 w-3.5" />
						{$t('Move up')}
					</button>
					<button type="button" class="k-btn k-btn-sm" disabled={editingPlace === $docVaults.length - 1} onclick={() => moveVault(editingVault!.id, editingPlace + 1)}>
						<ArrowDown class="h-3.5 w-3.5" />
						{$t('Move down')}
					</button>
				</div>
			{/if}

			{#if showEditModal && editingVault}
				<!-- Danger Zone -->
				<div class="mt-5 border-t border-[var(--color-border)] pt-4">
					{#if !showDeleteConfirm}
						<button onclick={() => (showDeleteConfirm = true)} class="k-btn k-btn-ghost k-btn-sm !text-[var(--color-danger)]">
							<Trash2 class="h-3.5 w-3.5" />
							{$t('Delete this vault…')}
						</button>
					{:else}
						<div class="space-y-3">
							<div class="flex items-start gap-2">
								<AlertTriangle class="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-danger)]" />
								<p class="text-sm text-[var(--color-text-muted)] [&_strong]:font-medium [&_strong]:text-[var(--color-text)]">
									{#if deleting?.last}
										{$t('This is your only vault. Create another one before deleting it.')}
									{:else if deleting && (deleting.notes > 0 || deleting.folders > 0)}
										{$t('This vault still has {what}. Move them to another vault or to the trash first; then it can be deleted.', {
											what:
												deleting.notes > 0 && deleting.folders > 0
													? $t('{notes} and {folders}', { notes: $t.n(deleting.notes, '{n} note', '{n} notes'), folders: $t.n(deleting.folders, '{n} folder', '{n} folders') })
													: deleting.notes > 0
														? $t.n(deleting.notes, '{n} note', '{n} notes')
														: $t.n(deleting.folders, '{n} folder', '{n} folders')
										})}
									{:else}
										{#if deleting && deleting.trashed > 1}
											{@html $t.html("This permanently deletes the vault and the {count} items in its trash, and can't be undone. Type <strong>{name}</strong> to confirm.", { count: deleting.trashed, name: editingVault.name })}
										{:else if deleting && deleting.trashed === 1}
											{@html $t.html("This permanently deletes the vault and the one item in its trash, and can't be undone. Type <strong>{name}</strong> to confirm.", { name: editingVault.name })}
										{:else}
											{@html $t.html("This permanently deletes the vault, and can't be undone. Type <strong>{name}</strong> to confirm.", { name: editingVault.name })}
										{/if}
									{/if}
								</p>
							</div>

							<input
								type="text"
								bind:value={deleteConfirmName}
								placeholder={$t('Vault name')}
								aria-label={$t('Type vault name to confirm')}
								class="k-input"
								onkeydown={(e) => e.key === 'Enter' && handleDeleteVault()}
							/>

							{#if deleteError}
								<p class="text-xs text-[var(--color-danger)]">{deleteError}</p>
							{/if}

							<div class="flex justify-end gap-2">
								<button
									onclick={() => {
										showDeleteConfirm = false;
										deleteConfirmName = '';
										deleteError = null;
									}}
									class="k-btn k-btn-ghost k-btn-sm"
								>
									{$t('Cancel')}
								</button>
								<button
									onclick={handleDeleteVault}
									disabled={deleteConfirmName.trim() !== editingVault.name || !deletable}
									class="k-btn k-btn-danger k-btn-sm"
								>
									{$t('Delete vault')}
								</button>
							</div>
						</div>
					{/if}
				</div>
			{/if}

			<div class="mt-5 flex justify-end gap-2">
				<button onclick={closeModals} class="k-btn k-btn-ghost">{$t('Cancel')}</button>
				<button
					onclick={showEditModal ? handleUpdateVault : handleCreateVault}
					disabled={!formName.trim()}
					class="k-btn k-btn-primary"
				>
					{showEditModal ? $t('Save') : $t('Create vault')}
				</button>
			</div>
		</div>
	</div>
{/if}

{#if linkedDialog}
	<LinkedVaultDialog config={linkedDialog === true ? undefined : linkedDialog} onclose={() => (linkedDialog = null)} />
{/if}

<style>
	.vault-current {
		background: var(--color-active);
	}

	/* Where a dragged vault would land */
	.vault-drop {
		box-shadow: inset 0 2px 0 var(--color-accent);
	}

	/* The file input inside is what takes the focus */
	.upload-label {
		position: relative;
		cursor: pointer;
	}

	.upload-label:focus-within {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
</style>
