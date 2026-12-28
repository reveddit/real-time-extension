import { setArchiveSettings } from '../storage'
import { inIncognitoContext } from '../viewer'
import { Button } from './components'

// Turns private copies on where a page is about them (12-19): the removals
// page, History's welcome and the welcome page. The page hears that they're on
// from storage, whoever turned them on (archive-on.ts). Private windows keep
// none, so there's no button there.
export const TurnItOn = () =>
  inIncognitoContext() ? null : (
    <Button variant="primary" onClick={() => setArchiveSettings({ on: true }).catch(() => {})}>
      Turn it on
    </Button>
  )
