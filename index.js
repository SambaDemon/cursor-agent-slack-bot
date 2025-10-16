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
const wslUser = process.env.WSL_USER || 'readonly-user'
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
    } catch (err) {
        // no template file present; fall back to raw question
        log('[buildPromptWithTemplate] Template file not found or unreadable, using raw question', { 
            path: promptTemplatePath, 
            error: err.code || err.message 
        })
    }
    if (template && template.trim()) {
        try {
            if (template.includes('{{QUESTION}}')) {
                return template.replace(/\{\{QUESTION\}\}/g, userQuestion)
            }
            return `${template.trim()}\n\n${userQuestion}`
        } catch (err) {
            log('[buildPromptWithTemplate] Error processing template, using raw question', { error: err.message })
            return userQuestion
        }
    }
    return userQuestion
}

function getResumeMessageId(event) {
    // For regular messages: use the message's own ts
    if (!event.thread_ts) {
        log('[getResumeMessageId] Regular message - using own ts:', event.ts)
        return event.ts
    }
    
    // For thread messages: use the thread_ts (which is the parent message's ts)
    // This ensures we resume from the original message that started the thread
    log('[getResumeMessageId] Thread message - using parent ts:', event.thread_ts, 'current ts:', event.ts)
    return event.thread_ts
}

function runCursorAgentInWsl(prompt, { timeoutMs = 240000, resumeId = null } = {}) {
	return new Promise((resolve, reject) => {
		const workingDir = workDirWslEnv || windowsPathToWsl(workDirWin)
		// Strip CRLF and escape single quotes for bash
		const cleanPrompt = prompt.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
		const escapedPrompt = cleanPrompt.replace(/'/g, "'\\''")
		
		// Build command with optional --resume parameter
		let bashCmd = `cd ${workingDir} && ${cursorAgentCmd} -p '${escapedPrompt}'`
		if (resumeId) {
			const escapedResumeId = resumeId.replace(/'/g, "'\\''")
			bashCmd += ` --resume '${escapedResumeId}'`
		}
		
		log('[cursor-agent] start', { distro: wslDistro, user: wslUser, cwd: workingDir, promptLen: cleanPrompt.length, resumeId })
		const args = ['-d', wslDistro, '-u', wslUser, 'bash', '-lc', bashCmd]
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

async function safeSay(say, params) {
	try {
		await say(params)
		return true
	} catch (err) {
		log('[safeSay] failed', { error: err.message || String(err), params })
		return false
	}
}

async function handleQuestion({ say, event, text, thread_ts }) {
	const question = text || ''
	if (!question.trim()) {
		await safeSay(say, { thread_ts, text: 'Please provide a question.' })
		return
	}
	
	// Determine the correct message ID for resuming
	const resumeId = getResumeMessageId(event)
	const isResuming = resumeId !== event.ts // If resumeId != current message ts, we're resuming
	
	log('[handleQuestion] received', { thread_ts, textLen: question.length, resumeId, isResuming })
	await safeSay(say, { thread_ts, text: 'Processing with cursor-agent…' })
	
	try {
		// Only use template for first messages, not when resuming conversations
		const combinedPrompt = isResuming ? question : buildPromptWithTemplate(question)
		log('[handleQuestion] combinedPrompt', { length: combinedPrompt.length, isResuming })
		
		let answer
		try {
			answer = await runCursorAgentInWsl(combinedPrompt, { resumeId })
		} catch (cursorErr) {
			// cursor-agent specific error
			const errMsg = cursorErr.message || String(cursorErr)
			log('[handleQuestion] cursor-agent error', { error: errMsg })
			
			// Provide helpful error message based on error type
			let userMessage = '❌ **cursor-agent Error**\n\n'
			if (errMsg.includes('timed out')) {
				userMessage += 'The request took too long to process (timeout). Please try a simpler question or try again later.'
			} else if (errMsg.includes('spawn') || errMsg.includes('ENOENT')) {
				userMessage += 'Failed to start cursor-agent. Please check that WSL and cursor-agent are properly configured.'
			} else {
				userMessage += `\`\`\`\n${errMsg}\n\`\`\``
			}
			
			await safeSay(say, { thread_ts, text: userMessage })
			return
		}
		
		if (!answer || !answer.trim()) {
			log('[handleQuestion] empty answer received')
			await safeSay(say, { 
				thread_ts, 
				text: '⚠️ cursor-agent returned an empty response. Please try rephrasing your question.' 
			})
			return
		}
		
		const chunks = chunkText(answer, 3500)
		log('[handleQuestion] answer', { chunks: chunks.length, totalLen: answer.length })
		
		for (let i = 0; i < chunks.length; i++) {
			const success = await safeSay(say, { thread_ts, text: chunks[i] })
			if (!success) {
				log('[handleQuestion] failed to send chunk', { chunkIndex: i, totalChunks: chunks.length })
				// Try to notify about partial response
				await safeSay(say, { 
					thread_ts, 
					text: `⚠️ Failed to send complete response (sent ${i}/${chunks.length} parts). Please try again.` 
				})
				break
			}
		}
	} catch (err) {
		// Catch any other unexpected errors
		const msg = (err && err.message) ? err.message : String(err)
		const stack = err && err.stack ? err.stack : ''
		log('[handleQuestion] unexpected error', { message: msg, stack })
		await safeSay(say, { 
			thread_ts, 
			text: `❌ **Unexpected Error**\n\nSomething went wrong while processing your request.\n\`\`\`\n${msg}\n\`\`\`` 
		})
	}
}

app.event('app_mention', async ({ event, say }) => {
	try {
		log('[event:app_mention] received', { channel: event.channel, ts: event.ts, raw: event.text })
		const ts = event.thread_ts || event.ts
		const text = (event.text || '').replace(/<@[^>]+>\s*/, '')
		await handleQuestion({ say, event, text, thread_ts: ts })
	} catch (err) {
		log('[event:app_mention] handler error', { error: err.message || String(err), stack: err.stack })
		// Try to notify user about the error
		try {
			const ts = event.thread_ts || event.ts
			await safeSay(say, { 
				thread_ts: ts, 
				text: '❌ Failed to process your mention. Please try again later.' 
			})
		} catch (innerErr) {
			log('[event:app_mention] failed to send error notification', { error: innerErr.message })
		}
	}
})

app.message(async ({ message, say }) => {
	try {
		if (message.subtype) return
		const channelType = message.channel_type
		if (channelType !== 'im' && channelType !== 'mpim') return
		log('[event:message.im] received', { channel: message.channel, ts: message.ts })
		const ts = message.thread_ts || message.ts
		log('[event:message.im] ts', ts)
		const text = message.text || ''
		await handleQuestion({ say, event: message, text, thread_ts: ts })
	} catch (err) {
		log('[event:message] handler error', { error: err.message || String(err), stack: err.stack })
		// Try to notify user about the error
		try {
			const ts = message.thread_ts || message.ts
			await safeSay(say, { 
				thread_ts: ts, 
				text: '❌ Failed to process your message. Please try again later.' 
			})
		} catch (innerErr) {
			log('[event:message] failed to send error notification', { error: innerErr.message })
		}
	}
})

;(async () => {
	try {
		await app.start()
		log('✅ Slack bot running in Socket Mode')
	} catch (err) {
		log('❌ Failed to start Slack app:', err.message || String(err))
		log('Stack:', err.stack)
		process.exit(1)
	}
	
	// Startup self-test for cursor-agent (short timeout, once at boot)
	if (process.env.SKIP_STARTUP_TEST !== 'true') {
		try {
			const testPrompt = 'ping'
			const result = await runCursorAgentInWsl(testPrompt, { timeoutMs: 30000 })
			log('[startup-self-test] ✅ cursor-agent OK, sample output length:', result.length)
		} catch (e) {
			log('[startup-self-test] ⚠️ cursor-agent FAILED (bot will still run, set SKIP_STARTUP_TEST=true in .env to skip):', e && e.message ? e.message : e)
			log('[startup-self-test] The bot will continue running but may fail when processing questions.')
		}
	} else {
		log('[startup-self-test] skipped (SKIP_STARTUP_TEST=true)')
	}
})()

app.error((error) => {
	// Global error handler for Bolt framework errors
	log('[bolt:error] Global error caught:', {
		message: error.message || String(error),
		code: error.code || 'N/A',
		stack: error.stack
	})
	// Don't crash - let the bot continue running
})

// Handle uncaught exceptions and unhandled rejections to prevent crash
process.on('uncaughtException', (error) => {
	log('[process:uncaughtException] ❌ Critical error:', {
		message: error.message || String(error),
		stack: error.stack
	})
	// Log but don't exit - try to keep the bot running
})

process.on('unhandledRejection', (reason, promise) => {
	log('[process:unhandledRejection] ⚠️ Unhandled promise rejection:', {
		reason: reason instanceof Error ? reason.message : String(reason),
		stack: reason instanceof Error ? reason.stack : undefined
	})
	// Log but don't exit - try to keep the bot running
})


