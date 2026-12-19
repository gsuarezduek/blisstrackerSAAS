import { useWorkspace } from '../context/WorkspaceContext'
import { todayInTz } from '../utils/todayInTz'

// "Hoy" ("YYYY-MM-DD") en la zona del workspace. Ver utils/todayInTz.js.
export default function useWorkspaceToday() {
  const tz = useWorkspace()?.workspace?.timezone
  return todayInTz(tz)
}
