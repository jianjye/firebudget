import { useState } from 'react'
import { Copy, ExternalLink, Eye, EyeOff, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useMcp } from '@/hooks/useMcp'
import { openExternalUrl } from '@/lib/externalLinks'
import type { McpStatus } from '@/types'

const MASK = '•'.repeat(24)

function relativeTime(iso: string): string {
  const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000)
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  const abs = Math.abs(seconds)
  if (abs < 60) return rtf.format(seconds, 'second')
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), 'minute')
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), 'hour')
  return rtf.format(Math.round(seconds / 86400), 'day')
}

function statusText(status: McpStatus): string {
  if (status.error) return `Error: ${status.error}`
  if (status.state === 'running') {
    const last = status.last_request_at ? ` · Last request ${relativeTime(status.last_request_at)}` : ''
    return `Running on 127.0.0.1:${status.port}${last}`
  }
  return 'Off'
}

function snippets(url: string, token: string) {
  return {
    codex: `[mcp_servers.firebudget]\nurl = "${url}"\nhttp_headers = { "Authorization" = "Bearer ${token}" }`,
    claude: `claude mcp add --transport http --scope user firebudget ${url} --header "Authorization: Bearer ${token}"`,
    hermes: [
      'mcp_servers:',
      '  firebudget:',
      `    url: "${url}"`,
      '    headers:',
      `      Authorization: "Bearer ${token}"`,
    ].join('\n'),
    antigravity: JSON.stringify(
      {
        mcpServers: {
          firebudget: {
            url,
            headers: {
              Authorization: `Bearer ${token}`,
            },
          },
        },
      },
      null,
      2,
    ),
    dsh: [
      '- insert:',
      '  - id: mcp-firebudget',
      "    name: '@deepseek-ai/dsh-mcp-client'",
      '    config:',
      '      serverName: firebudget',
      '      transport: streamable-http',
      `      url: ${url}`,
      '      headers:',
      `        Authorization: "Bearer ${token}"`,
    ].join('\n'),
    other: `URL: ${url}\nHeader: Authorization: Bearer ${token}`,
  }
}

export function AgentAccessCard() {
  const { status, isLoading, error, setEnabled, rotate, getToken } = useMcp()
  const [token, setToken] = useState<string | null>(null)
  const [tokenMissing, setTokenMissing] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const [confirmRotate, setConfirmRotate] = useState(false)

  async function resolveToken(): Promise<string | null> {
    if (token) return token
    try {
      const value = await getToken()
      setTokenMissing(value === null)
      setToken(value)
      return value
    } catch {
      toast.error('Could not load the token.')
      return null
    }
  }

  async function toggleReveal() {
    if (revealed) {
      setRevealed(false)
      return
    }
    if (await resolveToken()) setRevealed(true)
  }

  async function copyToken() {
    const value = await resolveToken()
    if (!value) return
    await navigator.clipboard.writeText(value)
    toast.success('Token copied')
  }

  async function copySnippet(kind: 'codex' | 'claude' | 'hermes' | 'antigravity' | 'dsh' | 'other') {
    if (!status) return
    const value = await resolveToken()
    if (!value) return
    await navigator.clipboard.writeText(snippets(status.endpoint_url, value)[kind])
    toast.success('Copied')
  }

  function confirmRotation() {
    rotate.mutate(undefined, {
      onSuccess: (next) => {
        setToken(next)
        setTokenMissing(false)
        setConfirmRotate(false)
        toast.success('Token rotated')
      },
      onError: () => toast.error('Could not rotate the token.'),
    })
  }

  const shownToken = revealed && token ? token : '<token>'
  const code = status ? snippets(status.endpoint_url, shownToken) : null

  return (
    <Card className="border-slate-800 bg-slate-900">
      <CardHeader>
        <CardTitle className="text-lg text-slate-100">Agent access (MCP)</CardTitle>
        <CardDescription>
          Let local AI agents (Codex, Claude Code, Hermes, Antigravity, DeepSeek Harness, and other MCP clients) read this budget and import statements while FireBudget is open.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : error || !status ? (
          <div role="alert" className="rounded-md border border-red-900 bg-red-950 p-3 text-red-200">
            {error instanceof Error ? error.message : 'Could not load agent access status.'}
          </div>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <Switch
                checked={status.enabled}
                disabled={setEnabled.isPending}
                onCheckedChange={() => setEnabled.mutate(!status.enabled)}
                aria-label="Allow local AI agents to access this budget"
              />
              <span className="text-slate-200">Allow local AI agents to access this budget</span>
            </div>
            <p role="status" aria-live="polite" className={status.error ? 'text-red-400' : 'text-slate-400'}>
              {statusText(status)}
            </p>

            <ul className="list-disc space-y-1 pl-5 text-slate-400">
              <li>Agents can read budgets, accounts and balances, categories, payees, transactions, monthly budgets, spending, and scheduled rows.</li>
              <li>They can import transactions, create categories, assign budget amounts, rename payees, and clear and reconcile.</li>
              <li>They can create accounts, edit, move, or delete transactions, set recurring end dates, and undo their own imports after a preview, but cannot convert transfers. Destructive and broad commits take a backup first.</li>
              <li>Anything an agent reads is sent to the agent's model provider.</li>
            </ul>

            {status.enabled && (
              <>
                {tokenMissing ? (
                  <p className="text-slate-400">Turn on access to generate a token</p>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-slate-500">Token</span>
                    <code className="break-all rounded bg-slate-950 px-2 py-1 font-mono text-xs text-slate-200">
                      {revealed && token ? token : MASK}
                    </code>
                    <Button type="button" variant="ghost" size="sm" onClick={toggleReveal} className="text-slate-300">
                      {revealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      {revealed ? 'Hide' : 'Reveal'}
                    </Button>
                    <Button type="button" variant="ghost" size="sm" onClick={copyToken} className="text-slate-300">
                      <Copy className="h-4 w-4" />
                      Copy
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setConfirmRotate(true)}
                      className="border-slate-800 text-slate-200 hover:bg-slate-800"
                    >
                      <RefreshCw className="h-4 w-4" />
                      Rotate token
                    </Button>
                  </div>
                )}

                {code && (
                  <Tabs defaultValue="codex">
                    <TabsList className="h-auto max-w-full flex-wrap justify-start">
                      <TabsTrigger value="codex">Codex</TabsTrigger>
                      <TabsTrigger value="claude">Claude Code</TabsTrigger>
                      <TabsTrigger value="hermes">Hermes</TabsTrigger>
                      <TabsTrigger value="antigravity">Antigravity</TabsTrigger>
                      <TabsTrigger value="dsh">DeepSeek Harness</TabsTrigger>
                      <TabsTrigger value="other">Other</TabsTrigger>
                    </TabsList>
                    <TabsContent value="codex">
                      <Snippet
                        text={code.codex}
                        onCopy={() => copySnippet('codex')}
                        caption="Add to ~/.codex/config.toml. Works for the ChatGPT desktop app, Codex CLI, and IDE extension. The app's Add server form cannot set this header. Verify with /mcp."
                        linkLabel="Codex MCP docs"
                        linkUrl="https://learn.chatgpt.com/docs/extend/mcp"
                      />
                    </TabsContent>
                    <TabsContent value="claude">
                      <Snippet
                        text={code.claude}
                        onCopy={() => copySnippet('claude')}
                        caption="Works for the Claude Code CLI and the Claude desktop app's Code tab. Verify with /mcp."
                        linkLabel="Claude Code MCP docs"
                        linkUrl="https://code.claude.com/docs/en/mcp"
                      />
                    </TabsContent>
                    <TabsContent value="hermes">
                      <Snippet
                        text={code.hermes}
                        onCopy={() => copySnippet('hermes')}
                        caption="Add to ~/.hermes/config.yaml, then run /reload-mcp (or verify with hermes mcp test firebudget)."
                        linkLabel="Hermes MCP docs"
                        linkUrl="https://hermesagent.com/docs/user-guide/features/mcp"
                      />
                    </TabsContent>
                    <TabsContent value="antigravity">
                      <Snippet
                        text={code.antigravity}
                        onCopy={() => copySnippet('antigravity')}
                        caption="Add to ~/.gemini/config/mcp_config.json (under mcpServers)."
                        linkLabel="Antigravity MCP docs"
                        linkUrl="https://antigravity.google/docs/mcp"
                      />
                    </TabsContent>
                    <TabsContent value="dsh">
                      <Snippet
                        text={code.dsh}
                        onCopy={() => copySnippet('dsh')}
                        caption="Add to ~/.dsh/profiles/web/cordis.patch.yml (or your active profile patch file), then restart DeepSeek Harness."
                        linkLabel="DeepSeek Harness MCP docs"
                        linkUrl="https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/mcp/mcp-client"
                      />
                    </TabsContent>
                    <TabsContent value="other">
                      <Snippet
                        text={code.other}
                        onCopy={() => copySnippet('other')}
                        caption="Use with any MCP client that supports Streamable HTTP and custom headers."
                      />
                    </TabsContent>
                  </Tabs>
                )}
              </>
            )}
          </>
        )}
      </CardContent>

      <ConfirmationDialog
        open={confirmRotate}
        onOpenChange={setConfirmRotate}
        title="Rotate token?"
        description="Agents using the old token stop working immediately. Update your agent configuration afterwards."
        confirmText="Rotate"
        onConfirm={confirmRotation}
        isLoading={rotate.isPending}
      />
    </Card>
  )
}

interface SnippetProps {
  text: string
  onCopy: () => void
  caption?: string
  linkLabel?: string
  linkUrl?: string
}

function Snippet({ text, onCopy, caption, linkLabel, linkUrl }: SnippetProps) {
  return (
    <div className="space-y-2">
      <div className="relative">
        <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-slate-800 bg-slate-950 p-3 pr-20 font-mono text-xs text-slate-200">
          {text}
        </pre>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onCopy}
          className="absolute right-1 top-1 text-slate-300"
        >
          <Copy className="h-4 w-4" />
          Copy
        </Button>
      </div>
      {caption && <p className="text-xs text-slate-400">{caption}</p>}
      {linkLabel && linkUrl && (
        <button
          type="button"
          onClick={() => void openExternalUrl(linkUrl)}
          className="inline-flex cursor-pointer items-center gap-1 text-xs text-pink-400 hover:underline"
        >
          {linkLabel}
          <ExternalLink className="h-3 w-3" />
        </button>
      )}
    </div>
  )
}
