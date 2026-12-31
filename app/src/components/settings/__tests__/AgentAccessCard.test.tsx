import { beforeEach, describe, expect, it } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { AgentAccessCard } from '../AgentAccessCard'

const off = { enabled: false, state: 'off', port: 37542, endpoint_url: 'http://127.0.0.1:37542/mcp', error: null, last_request_at: null }
const running = { ...off, enabled: true, state: 'running' }

describe('AgentAccessCard', () => {
  beforeEach(() => {
    mockInvoke('mcp_get_token', () => 'secret-token-123')
  })

  it('is off by default and shows the disclosure', async () => {
    mockInvoke('mcp_status', () => off)
    renderWithQuery(<AgentAccessCard />)
    expect(await screen.findByRole('switch', { name: /allow local ai agents/i })).not.toBeChecked()
    expect(screen.getByText(/create accounts, edit, move, or delete transactions/i)).toBeInTheDocument()
    expect(screen.getByText(/take a backup first/i)).toBeInTheDocument()
    expect(screen.getByText(/sent to the agent's model provider/i)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Off')
  })

  it('enables and shows running status', async () => {
    let enabled = false
    mockInvoke('mcp_status', () => (enabled ? running : off))
    mockInvoke('mcp_set_enabled', (args) => { enabled = args.enabled as boolean; return enabled ? running : off })
    renderWithQuery(<AgentAccessCard />)
    await userEvent.click(await screen.findByRole('switch', { name: /allow local ai agents/i }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Running on 127.0.0.1:37542'))
  })

  it('shows error status text', async () => {
    mockInvoke('mcp_status', () => ({ ...off, enabled: true, state: 'error', error: 'Port 37542 is unavailable' }))
    renderWithQuery(<AgentAccessCard />)
    expect(await screen.findByRole('status')).toHaveTextContent('Error: Port 37542 is unavailable')
  })

  it('masks the token until revealed and fills snippets', async () => {
    mockInvoke('mcp_status', () => running)
    renderWithQuery(<AgentAccessCard />)
    expect(await screen.findByText(/•{8}/)).toBeInTheDocument()
    expect(screen.queryByText(/secret-token-123/)).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /^codex$/i })).toHaveAttribute('data-state', 'active')

    await userEvent.click(screen.getByRole('button', { name: /reveal/i }))
    expect((await screen.findAllByText(/secret-token-123/)).length).toBeGreaterThan(0)
    expect(screen.getByText(/\[mcp_servers\.firebudget\]/)).toBeInTheDocument()
    expect(screen.getByText(/http_headers = \{ "Authorization" = "Bearer secret-token-123" \}/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: /claude code/i }))
    expect(
      screen.getByText(
        /claude mcp add --transport http --scope user firebudget http:\/\/127\.0\.0\.1:37542\/mcp --header "Authorization: Bearer secret-token-123"/,
      ),
    ).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: /hermes/i }))
    expect(screen.getByText(/mcp_servers:/)).toBeInTheDocument()
    expect(screen.getByText(/Authorization: "Bearer secret-token-123"/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: /antigravity/i }))
    expect(screen.getByText(/"mcpServers":/)).toBeInTheDocument()
    expect(screen.getByText(/"Authorization": "Bearer secret-token-123"/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: /deepseek harness/i }))
    expect(screen.getByText(/@deepseek-ai\/dsh-mcp-client/)).toBeInTheDocument()
    expect(screen.getByText(/Authorization: "Bearer secret-token-123"/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: /^other$/i }))
    expect(screen.getByText(/URL: http:\/\/127\.0\.0\.1:37542\/mcp/)).toBeInTheDocument()
    expect(screen.getByText(/Header: Authorization: Bearer secret-token-123/)).toBeInTheDocument()
  })

  it('prompts to turn on access when no token exists yet', async () => {
    mockInvoke('mcp_status', () => running)
    mockInvoke('mcp_get_token', () => null)
    renderWithQuery(<AgentAccessCard />)
    await userEvent.click(await screen.findByRole('button', { name: /reveal/i }))
    expect(await screen.findByText(/turn on access to generate a token/i)).toBeInTheDocument()
  })

  it('rotates only after confirmation', async () => {
    let rotated = 0
    mockInvoke('mcp_status', () => running)
    mockInvoke('mcp_rotate_token', () => { rotated += 1; return 'new-token-456' })
    renderWithQuery(<AgentAccessCard />)
    await userEvent.click(await screen.findByRole('button', { name: /rotate token/i }))
    expect(rotated).toBe(0)
    await userEvent.click(screen.getByRole('button', { name: /^rotate$/i }))
    await waitFor(() => expect(rotated).toBe(1))
  })

  it('renders MCP docs links for each harness and omits the unsupported-clients footer', async () => {
    mockInvoke('mcp_status', () => running)
    renderWithQuery(<AgentAccessCard />)

    expect(await screen.findByRole('button', { name: /codex mcp docs/i })).toBeInTheDocument()
    expect(screen.queryByText(/claude desktop chat, cowork, and chatgpt web are not supported yet/i)).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: /claude code/i }))
    expect(screen.getByRole('button', { name: /claude code mcp docs/i })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: /hermes/i }))
    expect(screen.getByRole('button', { name: /hermes mcp docs/i })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: /antigravity/i }))
    expect(screen.getByRole('button', { name: /antigravity mcp docs/i })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: /deepseek harness/i }))
    expect(screen.getByRole('button', { name: /deepseek harness mcp docs/i })).toBeInTheDocument()
  })
})
