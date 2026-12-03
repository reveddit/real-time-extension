// Whether the personal archive is on, as an extension page shows it (the
// what's-new page, the welcome banner): null until read, then followed as it
// changes anywhere, such as from the popup's invite
import { useEffect, useState } from 'react'
import { ARCHIVE_SETTINGS_KEY, archiveSettingsOf, getArchiveSettings } from './storage'

export function useArchiveOn(): boolean | null {
    const [on, setOn] = useState<boolean | null>(null)
    useEffect(() => {
        getArchiveSettings().then(
            settings => setOn(settings.on),
            () => setOn(false),
        )
        const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
            if (area === 'local' && ARCHIVE_SETTINGS_KEY in changes) {
                setOn(archiveSettingsOf(changes[ARCHIVE_SETTINGS_KEY].newValue).on)
            }
        }
        chrome.storage.onChanged.addListener(onStorageChanged)
        return () => chrome.storage.onChanged.removeListener(onStorageChanged)
    }, [])
    return on
}
