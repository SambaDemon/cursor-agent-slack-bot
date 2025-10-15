'use strict'

const { App, LogLevel } = require('@slack/bolt')
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
require('dotenv').config()

// Env
const slackBotToken = process.env.SLACK_BOT_TOKEN
const slackAppToken = process.env.SLACK_APP_TOKEN
const workDirWin = process.env.WORK_DIR_WIN || process.cwd()
const workDirWslEnv = process.env.WORK_DIR_WSL || ''
const wslDistro = process.env.WSL_DISTRO || 'Ubuntu'
const cursorAgentCmd = process.env.CURSOR_AGENT_CMD || 'cursor-agent'
const promptTemplatePath = process.env.PROMPT_TEMPLATE_PATH || path.join(process.cwd(), 'prompt_template.md')
const logLevelEnv = (process.env.LOG_LEVEL || 'INFO').toUpperCase()
const boltLogLevel = LogLevel[logLevelEnv] || LogLevel.INFO

const log = (...args) => {
	console.log(new Date().toISOString(), ...args)
}

if (!slackBotToken || !slackAppToken) {
	console.error('Missing SLACK_BOT_TOKEN or SLACK_APP_TOKEN in .env')
	process.exit(1)
}

function windowsPathToWsl(winPath) {
	if (!winPath) return ''
	const driveMatch = winPath.match(/^[A-Za-z]:/)
	if (!driveMatch) return winPath.replace(/\\/g, '/')
	const drive = driveMatch[0][0].toLowerCase()
	const withoutDrive = winPath.slice(2).replace(/\\/g, '/')
	return `/mnt/${drive}${withoutDrive.startsWith('/') ? '' : '/'}${withoutDrive}`
}

function chunkText(text, max = 3500) {
	const chunks = []
	let i = 0
	while (i < text.length) {
		chunks.push(text.slice(i, i + max))
		i += max
	}
	return chunks
}

function buildPromptWithTemplate(userQuestion) {
    let template = ''
    try {
        template = fs.readFileSync(promptTemplatePath, 'utf8')
    } catch (_) {
        // no template file present; fall back to raw question
    }
    if (template && template.trim()) {
        if (template.includes('{{QUESTION}}')) {
            return template.replace(/\{\{QUESTION\}\}/g, userQuestion)
        }
        return `${template.trim()}\n\n${userQuestion}`
    }
    return userQuestion
}

function runCursorAgentInWsl(prompt, { timeoutMs = 240000 } = {}) {
	return new Promise((resolve, reject) => {
		const workingDir = workDirWslEnv || windowsPathToWsl(workDirWin)
		// Strip CRLF and escape single quotes for bash
		const cleanPrompt = prompt.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
		const escapedPrompt = cleanPrompt.replace(/'/g, "'\\''")
		const bashCmd = `cd ${workingDir} && ${cursorAgentCmd} -p '${escapedPrompt}'`
		log('[cursor-agent] start', { distro: wslDistro, cwd: workingDir, promptLen: cleanPrompt.length })
		const args = ['-d', wslDistro, 'bash', '-lc', bashCmd]
		const child = spawn('wsl', args, { stdio: ['ignore', 'pipe', 'pipe'] })

		let stdout = ''
		let stderr = ''
		let finished = false

		const timer = setTimeout(() => {
			if (!finished) {
				finished = true
				child.kill()
				reject(new Error('cursor-agent timed out'))
			}
		}, timeoutMs)

		child.stdout.on('data', (d) => { stdout += d.toString() })
		child.stderr.on('data', (d) => { stderr += d.toString() })
		child.on('error', (err) => {
			if (finished) return
			finished = true
			clearTimeout(timer)
			log('[cursor-agent] error', err)
			reject(err)
		})
		child.on('close', (code) => {
			if (finished) return
			finished = true
			clearTimeout(timer)
			log('[cursor-agent] close', { code, stdoutLen: stdout.length, stderrLen: stderr.length })
			if (stderr) {
				log('[cursor-agent] stderr (truncated):', stderr.slice(0, 500))
			}
			if (code === 0) {
				resolve(stdout.trim())
			} else {
				reject(new Error(stderr.trim() || `cursor-agent exited with code ${code}`))
			}
		})
	})
}

const app = new App({
	token: slackBotToken,
	appToken: slackAppToken,
	socketMode: true,
	logLevel: boltLogLevel
})

async function handleQuestion({ say, event, text, thread_ts }) {
	const question = text || ''
	if (!question.trim()) {
		await say({ thread_ts, text: 'Please provide a question.' })
		return
	}
	log('[handleQuestion] received', { thread_ts, textLen: question.length })
	await say({ thread_ts, text: 'Processing with cursor-agent…' })
	try {
		const combinedPrompt = buildPromptWithTemplate(question)
		log('[handleQuestion] combinedPrompt', { length: combinedPrompt.length })
        const answer = await runCursorAgentInWsl(combinedPrompt)
		const chunks = chunkText(answer, 3500)
		log('[handleQuestion] answer', { chunks: chunks.length, totalLen: answer.length })
		for (const chunk of chunks) {
			await say({ thread_ts, text: chunk })
		}
	} catch (err) {
		const msg = (err && err.message) ? err.message : String(err)
		log('[handleQuestion] error', msg)
		await say({ thread_ts, text: `Error: ${msg}` })
	}
}

app.event('app_mention', async ({ event, say }) => {
    log('[event:app_mention] received', { channel: event.channel, ts: event.ts, raw: event.text })
	const ts = event.thread_ts || event.ts
	const text = (event.text || '').replace(/<@[^>]+>\s*/, '')
	await handleQuestion({ say, event, text, thread_ts: ts })
})

app.message(async ({ message, say }) => {
	if (message.subtype) return
	const channelType = message.channel_type
	if (channelType !== 'im' && channelType !== 'mpim') return
	log('[event:message.im] received', { channel: message.channel, ts: message.ts })
	const ts = message.thread_ts || message.ts
	const text = message.text || ''
	await handleQuestion({ say, event: message, text, thread_ts: ts })
})

;(async () => {
	await app.start()
	log('Slack bot running in Socket Mode')
	// Startup self-test for cursor-agent (short timeout, once at boot)
	if (process.env.SKIP_STARTUP_TEST !== 'true') {
		try {
			const testPrompt = 'ping'
			const result = await runCursorAgentInWsl(testPrompt, { timeoutMs: 30000 })
			log('[startup-self-test] cursor-agent OK, sample output length:', result.length)
		} catch (e) {
			log('[startup-self-test] cursor-agent FAILED (set SKIP_STARTUP_TEST=true in .env to skip):', e && e.message ? e.message : e)
		}
	} else {
		log('[startup-self-test] skipped (SKIP_STARTUP_TEST=true)')
	}
})()

app.error((error) => {
	log('[bolt:error]', error)
})


