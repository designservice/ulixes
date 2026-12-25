import { setIcon } from 'obsidian';
import { AppearanceBand } from './appearance-picker';
import { FolderAppearanceModal } from './folder-appearance-modal';
import { onPromptEnter } from './prompts';
import { startPhoneSheet } from './phone-sheet';

/** Share the create sheet's full-width picker and top confirmation control.
 * Persist through the same rename/appearance transaction as desktop. */
export class PhoneAppearanceModal extends FolderAppearanceModal {
  onOpen(): void {
    this.modalEl.addClass('ms-has-phone-commit');
    this.titleEl.setText(this.t(...this.labels.title));
    this.contentEl.addClass('manuscript-studio-modal','ms-create-with-appearance');
    const name = this.contentEl.createEl('input', { type:'text', cls:'ms-phone-edit-name',
      attr:{'aria-label':this.t(...this.labels.name)} });
    name.value = this.editedName;
    const band = new AppearanceBand(this.t, {icon:this.selectedIcon, color:this.selectedColor});
    band.mount(this.contentEl, this.app);
    const done = this.modalEl.createEl('button', {cls:'ms-modal-commit clickable-icon',
      attr:{type:'button','aria-label':this.t('完成','Done')}});
    setIcon(done,'f7-check');
    const commit = () => {
      if (!name.value.trim() || this.saving) return;
      this.editedName = name.value;
      const selection = band.value;
      this.selectedIcon = selection.icon;
      this.selectedColor = selection.color;
      void this.save(done);
    };
    name.addEventListener('input', () => { done.disabled = !name.value.trim(); });
    onPromptEnter(name,commit);
    done.addEventListener('click',commit);
    startPhoneSheet(this.modalEl,this.contentEl);
  }
}
