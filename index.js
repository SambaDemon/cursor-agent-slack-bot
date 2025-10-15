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
		const base64Prompt = Buffer.from(prompt, 'utf8').toString('base64')
		const bashCmd = `cd ${workingDir} && PROMPT=$(echo ${base64Prompt} | base64 -d); ${cursorAgentCmd} -p "$PROMPT"`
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
			reject(err)
		})
		child.on('close', (code) => {
			if (finished) return
			finished = true
			clearTimeout(timer)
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
	logLevel: LogLevel.INFO
})

async function handleQuestion({ say, event, text, thread_ts }) {
	const question = text || ''
	if (!question.trim()) {
		await say({ thread_ts, text: 'Please provide a question.' })
		return
	}
	await say({ thread_ts, text: 'Processing with cursor-agent…' })
	try {
        const combinedPrompt = buildPromptWithTemplate(question)
        const answer = await runCursorAgentInWsl(combinedPrompt)
		const chunks = chunkText(answer, 3500)
		for (const chunk of chunks) {
			await say({ thread_ts, text: chunk })
		}
	} catch (err) {
		const msg = (err && err.message) ? err.message : String(err)
		await say({ thread_ts, text: `Error: ${msg}` })
	}
}

app.event('app_mention', async ({ event, say }) => {
	const ts = event.thread_ts || event.ts
	const text = (event.text || '').replace(/<@[^>]+>\s*/, '')
	await handleQuestion({ say, event, text, thread_ts: ts })
})

app.message(async ({ message, say }) => {
	if (message.subtype) return
	const channelType = message.channel_type
	if (channelType !== 'im' && channelType !== 'mpim') return
	const ts = message.thread_ts || message.ts
	const text = message.text || ''
	await handleQuestion({ say, event: message, text, thread_ts: ts })
})

;(async () => {
	await app.start()
	console.log('Slack bot running in Socket Mode')
})()


