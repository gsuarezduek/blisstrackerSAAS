const express = require('express')
const router = express.Router()
const {
  getSharedFolder, searchSharedFolder, downloadSharedFile, sharedFileSignedUrl,
  getSharedFile, downloadSharedFileByToken, sharedFileByTokenSignedUrl,
} = require('../controllers/publicFiles.controller')
const { downloadZip: contentRetentionZip } = require('../controllers/workspace/contentRetention.controller')

// Sin auth — link público de solo lectura para compartir una carpeta de
// Archivos (mismo criterio que /api/public/proposal/:token): quien tiene el
// link navega/descarga su contenido y el de sus subcarpetas, nunca nada fuera
// de ese subárbol (ver isWithinSharedTree en el controller).
router.get('/shared-folder/:token',                  getSharedFolder)
router.get('/shared-folder/:token/search',            searchSharedFolder)
router.get('/shared-folder/:token/signed-url/:fileId', sharedFileSignedUrl)
router.get('/shared-folder/:token/download/:fileId',  downloadSharedFile)

// Mismo mecanismo, pero para compartir un ARCHIVO suelto en vez de una
// carpeta entera — el token identifica un único ProjectFile.
router.get('/shared-file/:token',                    getSharedFile)
router.get('/shared-file/:token/signed-url',         sharedFileByTokenSignedUrl)
router.get('/shared-file/:token/download',           downloadSharedFileByToken)

// Limpieza anual de Contenido: el ZIP de una parte, con el token de propósito
// acotado que emite POST /workspaces/current/content-retention/.../download-link.
router.get('/content-retention/zip', contentRetentionZip)

module.exports = router
