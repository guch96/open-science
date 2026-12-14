import { createContext } from 'react'
import type { NotebookEnvironmentStatus } from '../../../../shared/notebook'
export const NotebookFolderContext =
  createContext<NotebookEnvironmentStatus['folderAccess']>(undefined)
