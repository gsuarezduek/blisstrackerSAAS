const router = require('express').Router()
const { getEOS, updateEOS } = require('../controllers/eos.controller')
const {
  getPersonas, getPersonasHistory, getPersonasHistoryMonth, upsertRating,
  addStrike, updateStrike, liftStrike, removeStrike,
  createNode, updateNode, deleteNode,
} = require('../controllers/eosPeople.controller')
const {
  getScorecard, getAutoScorecard, createMetric, updateMetric, deleteMetric, upsertEntry,
  getScorecardNotesIndex, getScorecardNote,
} = require('../controllers/eosScorecard.controller')
const {
  getProcesses, createProcess, updateProcess, deleteProcess,
  createStep, updateStep, deleteStep,
} = require('../controllers/eosProcesses.controller')
const {
  getIssues, createIssue, updateIssue, deleteIssue,
} = require('../controllers/eosIssues.controller')
const {
  getRocks, createRock, updateRock, deleteRock,
  getWeek, createTodo, updateTodo, deleteTodo, sendTodoToDashboard,
  upsertMeeting, listSpecialMeetings,
  addParticipant, removeParticipant, seedParticipantsFromProject, startMeeting, finishMeeting,
} = require('../controllers/eosTraction.controller')
const {
  getAssessment, startRound, submitResponse, closeRound,
} = require('../controllers/orgAssessment.controller')
const { appendMeetingNotes, appendScorecardNote } = require('../controllers/eosNotes.controller')
const { auth } = require('../middleware/auth')
const { resolveWorkspace, workspaceAdminOnly } = require('../middleware/workspace')
const { requireFeatureFlag } = require('../lib/featureFlags')

router.use(auth)
router.use(resolveWorkspace)
router.use(requireFeatureFlag('eos'))
router.use(workspaceAdminOnly)

// Visión
router.get('/',   getEOS)
router.patch('/', updateEOS)

// Personas — Analizador
router.get('/personas',                 getPersonas)
router.get('/personas/history',         getPersonasHistory)
router.get('/personas/history/:month',  getPersonasHistoryMonth)
router.patch('/people-analyzer',        upsertRating)

// Personas — 3 Faltas
router.post('/strikes',          addStrike)
router.patch('/strikes/:id',     updateStrike)   // corregir el motivo / cargar el acuerdo
router.patch('/strikes/:id/lift', liftStrike)    // levantarla dejando por qué (no la borra)
router.delete('/strikes/:id',    removeStrike)   // borrar de verdad: la cargada por error

// Personas — Organigrama
router.post('/accountability',        createNode)
router.patch('/accountability/:id',   updateNode)
router.delete('/accountability/:id',  deleteNode)

// Datos — Scorecard
router.get('/scorecard',                         getScorecard)
router.get('/scorecard/auto',                    getAutoScorecard)
router.get('/scorecard/notes',                   getScorecardNotesIndex)
router.get('/scorecard/notes/:period',           getScorecardNote)
router.post('/scorecard/notes/:period',          appendScorecardNote)   // agrega al final del doc colaborativo
router.post('/scorecard',                        createMetric)
router.patch('/scorecard/:id',                   updateMetric)
router.delete('/scorecard/:id',                  deleteMetric)
router.put('/scorecard/:id/entries/:period',     upsertEntry)

// Procesos
router.get('/processes',                               getProcesses)
router.post('/processes',                              createProcess)
router.patch('/processes/:id',                         updateProcess)
router.delete('/processes/:id',                        deleteProcess)
router.post('/processes/:id/steps',                    createStep)
router.patch('/processes/:id/steps/:stepId',           updateStep)
router.delete('/processes/:id/steps/:stepId',          deleteStep)

// Asuntos — Issues
router.get('/issues',      getIssues)
router.post('/issues',     createIssue)
router.patch('/issues/:id', updateIssue)
router.delete('/issues/:id', deleteIssue)

// Tracción — Rocas
router.get('/traction/rocks',          getRocks)
router.post('/traction/rocks',         createRock)
router.patch('/traction/rocks/:id',    updateRock)
router.delete('/traction/rocks/:id',   deleteRock)

// Tracción — Semana (To-Dos + Meeting)
router.get('/traction/week',              getWeek)
router.post('/traction/todos',            createTodo)
router.patch('/traction/todos/:id',       updateTodo)
router.delete('/traction/todos/:id',      deleteTodo)
router.post('/traction/todos/:id/send-to-dashboard', sendTodoToDashboard)
router.get('/traction/meetings/special',  listSpecialMeetings)
router.put('/traction/meetings/:week',    upsertMeeting)
router.post('/traction/meetings/:week/notes',  appendMeetingNotes)   // agrega al final del doc colaborativo
router.post('/traction/meetings/:week/participants',       addParticipant)
router.post('/traction/meetings/:week/participants/from-project', seedParticipantsFromProject)
router.delete('/traction/meetings/:week/participants/:uid', removeParticipant)
router.post('/traction/meetings/:week/start',   startMeeting)
router.post('/traction/meetings/:week/finish',  finishMeeting)

// Evaluación Organizacional
router.get('/assessment',                          getAssessment)
router.post('/assessment/start',                   startRound)
router.post('/assessment/rounds/:id/response',     submitResponse)
router.post('/assessment/rounds/:id/close',        closeRound)

module.exports = router
