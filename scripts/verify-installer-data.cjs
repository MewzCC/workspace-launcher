// Compile and run the real NSIS backup/restore functions against synthetic local data.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launchpad-installer-test-'))
const install = path.join(root, 'installed')
const compiler = process.env.LAUNCHPAD_NSIS_COMPILER || path.join(process.env.LOCALAPPDATA, 'electron-builder/Cache/nsis/nsis-3.0.4.1/makensis.exe')
const repo = path.resolve(__dirname, '..')
const exe = path.join(root, 'verify.exe')
const source = path.join(root, 'verify.nsi')
assert(path.dirname(root).toLowerCase() === os.tmpdir().toLowerCase() && path.basename(root).startsWith('launchpad-installer-test-'))
fs.mkdirSync(path.join(install, 'models/local-fixture/animations'), { recursive: true })
fs.mkdirSync(path.join(install, 'LaunchPadData'), { recursive: true })
fs.writeFileSync(path.join(install, 'models/local-fixture/pet.json'), '{"id":"synthetic-local-fixture"}')
fs.writeFileSync(path.join(install, 'models/local-fixture/animations/frame.bin'), Buffer.from([0, 1, 2, 253, 254, 255]))
fs.writeFileSync(path.join(install, 'LaunchPadData/database-fixture.txt'), 'Synthetic local database fixture')
// Existing backups are never overwritten or merged into the new backup.
const oldBackup = `${install}.local-backup-1.0.9-0`
fs.mkdirSync(oldBackup)
fs.writeFileSync(path.join(oldBackup, 'keep.txt'), 'Earlier backup')
fs.writeFileSync(source, `Unicode true
Name "LaunchPad installer data verification"
OutFile "${exe}"
RequestExecutionLevel user
SilentInstall silent
!include LogicLib.nsh
!include FileFunc.nsh
!define VERSION "1.0.9"
!define INSTALL_REGISTRY_KEY "Software\\LaunchPad-Test-${path.basename(root)}"
!include "${path.join(repo, 'build/installer.nsh')}"
!macro _CHECK_APP_RUNNING
!macroend
!insertmacro customHeader
; Simulate the elevated path without stopping any real application or changing privileges.
!define UAC_IsInnerInstance '1 = 1'
!macro CHECK_APP_RUNNING
  !insertmacro customCheckAppRunning
!macroend
Section
  SetShellVarContext current
  StrCpy $INSTDIR "${install}"
  !insertmacro customInit
  ; This target is generated above and verified inside the unique temporary root.
  RMDir /r "$INSTDIR"
  CreateDirectory "$INSTDIR"
  Call launchpadRestoreLocalData
SectionEnd
`)
try {
  execFileSync(compiler, [`/X!addincludedir "${path.join(repo, 'node_modules/app-builder-lib/templates/nsis/include')}"`, source], { windowsHide: true, timeout: 30000, stdio: 'pipe' })
  execFileSync(exe, [], { windowsHide: true, timeout: 30000, stdio: 'pipe' })
  assert.equal(fs.readFileSync(path.join(install, 'models/local-fixture/pet.json'), 'utf8'), '{"id":"synthetic-local-fixture"}')
  assert.deepEqual(fs.readFileSync(path.join(install, 'models/local-fixture/animations/frame.bin')), Buffer.from([0, 1, 2, 253, 254, 255]))
  assert.equal(fs.readFileSync(path.join(install, 'LaunchPadData/database-fixture.txt'), 'utf8'), 'Synthetic local database fixture')
  assert.equal(fs.readFileSync(path.join(oldBackup, 'keep.txt'), 'utf8'), 'Earlier backup')
  assert(fs.existsSync(`${install}.local-backup-1.0.9-1/models/local-fixture/pet.json`), 'A separate backup remains on the same computer')
  console.log('PASS: real NSIS functions preserve nested pet files, binary animations, legacy data and prior backups across directory replacement')
} catch (error) {
  if (error.stdout) process.stderr.write(error.stdout)
  if (error.stderr) process.stderr.write(error.stderr)
  throw error
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
}
