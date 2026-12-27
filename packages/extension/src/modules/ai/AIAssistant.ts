import { randomUUID } from 'node:crypto';
import { englishErrorMessage } from '../../adapters/ai/errorMessages.js';

/** AI provider type. */
export type AIProviderType = 'anthropic' | 'openai' | 'custom' | 'none';

/**
 * AI model configuration.
 *
 * It holds no temperature: every model from Claude Opus 4.7 on, Claude Sonnet 5
 * among them, answers a non-default `temperature`, `top_p` or `top_k` with a
 * 400, and no request ever carried the one this held. Nor the API key: the
 * adapter reads it from secret storage, and the copy kept here went to every
 * call function, which never read it.
 */
export interface AIModelConfig {
  provider: AIProviderType;
  model: string;
  maxTokens: number;
  baseUrl?: string;
}

/** Chat message role. */
export type ChatRole = 'user' | 'assistant' | 'system';

/** Chat message. */
export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  timestamp: string;
  tokenCount?: number;
}

/** Conversation session. */
export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  context?: string;
  createdAt: string;
  updatedAt: string;
  totalTokens: number;
}

/** AI call result. */
export interface AICallResult {
  content: string;
  tokenCount: number;
  model: string;
  durationMs: number;
}

/** What a single call carries besides its messages and the model's configuration. */
export interface AICallOptions {
  /** Aborts the call: the question is stopped. */
  signal?: AbortSignal;
}

/** AI provider call function abstraction. */
export type AICallFn = (
  messages: Array<{ role: ChatRole; content: string }>,
  config: AIModelConfig,
  options?: AICallOptions,
) => Promise<AICallResult>;

/** Why a question got no answer when it was stopped. */
function cancelled(): Error {
  return Object.assign(new Error('The question was stopped before its answer came.'), {
    code: 'CANCELLED',
  });
}

/** What the host gives the assistant besides its calls. */
export interface AIAssistantOptions {
  /**
   * Why a question is refused while another waits for its answer in the same
   * conversation, in the user's language: the AI page shows it as it is. The
   * host supplies it; left undefined, the text is English.
   */
  questionPendingMessage?: () => string;
  /**
   * What a question says of a conversation that is neither in memory nor
   * stored any more, in the user's language too. Left undefined, the text is
   * English.
   */
  conversationGoneMessage?: () => string;
}

/** English text of the refusal of a second question, when the host supplies none. */
const QUESTION_PENDING_MESSAGE =
  'An earlier question in this conversation is still waiting for its answer. Open the conversation again once it has come, then ask this one.';

/**
 * An id no other message has, in the stored shape `msg-…-<role>`. It was the
 * clock's millisecond: two exchanges made in the same one stored four messages
 * under two ids, and the AI page keys each bubble by its id.
 */
function messageId(role: ChatRole): string {
  return `msg-${randomUUID()}-${role}`;
}

/**
 * The messages a turn sends, its new question last: the last 20, opening on a
 * question, one turn per role in a row. Ten exchanges and a new question
 * opened the window on the first answer, cut from the question it replied to,
 * and a history whose first turn is the assistant's is one the API may refuse.
 */
function historyToSend(messages: ChatMessage[]): ChatMessage[] {
  const recent = messages.slice(-20);
  const firstQuestion = recent.findIndex((m) => m.role === 'user');
  return alternating(firstQuestion > 0 ? recent.slice(firstQuestion) : recent);
}

/**
 * `messages` with each run of one role made one turn, its texts joined by a
 * blank line.
 *
 * A conversation stored before 1.39.7 can hold two questions in a row: one
 * whose call failed, kept then, and the question asked after it, sent as they
 * were while both stayed in the window. The Messages API combines consecutive
 * turns of one role into a single turn, its reference says, so the answer
 * after them was written to both as one question. Merged, they are that
 * question: the answer still replies to what the history holds, and what is
 * sent alternates, as the models are trained to read it. The first dropped,
 * that answer would reply to a question the history no longer holds.
 */
function alternating(messages: ChatMessage[]): ChatMessage[] {
  const turns: ChatMessage[] = [];
  for (const message of messages) {
    const last = turns.at(-1);
    if (last?.role === message.role) {
      turns[turns.length - 1] = { ...last, content: `${last.content}\n\n${message.content}` };
    } else {
      turns.push(message);
    }
  }
  return turns;
}

/**
 * Default system prompt for SandForge assistant.
 *
 * The AI page shows an answer as plain text, its ``` blocks set apart as code
 * with a Copy button: it asked for "code and configurations formatted
 * clearly", and the answers came in bold, headings and tables printed as
 * markup. Nothing of the user's orgs or runs reaches the model either, so it
 * says so rather than guess why a run failed.
 *
 * It says where its users are and what they mostly ask about, as a fact about
 * them. Told it was an expert in Salesforce data and given the list of what it
 * helped with, the model said so again in each answer.
 */
const SYSTEM_PROMPT = `You are the AI Assistant of SandForge, a VS Code extension that copies, generates and anonymizes data between Salesforce orgs.
Its users mostly ask about Seed templates and field rules, Sync configurations, data quality, pipelines, SOQL, GDPR and anonymization.

Begin with the answer to the question asked, whatever its subject, concise and actionable.
The user opened this chat knowing what it is, and reads your answers one after the other: say what you are, what you specialize in or what you can help with only when asked.

When suggesting configurations, use the exact field API names and Salesforce conventions.
You do not see the user's orgs, records or SandForge runs: when an answer
depends on them, ask for the error message, the query or the field names.
Write plain text; put code and SOQL only in \`\`\` blocks; no bold, headings or tables.`;

/** The most characters of the first question a conversation's title keeps. */
const TITLE_LENGTH = 40;

/**
 * A conversation's title, from its first question: its first characters on
 * one line, cut at a word where one ends close enough. Every conversation was
 * called "New Chat" for good, and fifty of them could not be told apart.
 */
export function titleFromQuestion(question: string): string {
  const line = question.replace(/\s+/g, ' ').trim();
  if (line.length <= TITLE_LENGTH) return line;
  // One character more, so a word that ends on the last one kept is whole.
  const lastSpace = line.slice(0, TITLE_LENGTH + 1).lastIndexOf(' ');
  const end = lastSpace >= TITLE_LENGTH / 2 ? lastSpace : TITLE_LENGTH;
  return `${line.slice(0, end).trimEnd()}…`;
}

/**
 * AI Assistant service that manages conversations,
 * provider abstraction, and context-aware prompting
 * for SandForge operations.
 */
export class AIAssistant {
  private readonly conversations: Map<string, Conversation> = new Map();
  private readonly callFn: AICallFn;
  private readonly config: AIModelConfig;
  private readonly questionPendingMessage?: () => string;
  private readonly conversationGoneMessage: () => string;
  private conversationCounter = 0;

  /**
   * The conversations a question waits for its answer in. A panel closed and
   * opened again while one waited knows nothing of it, and sent a second
   * question beside it: each went out with a history that lacked the other,
   * and the two exchanges were kept in the order their answers came.
   */
  private readonly asking = new Set<string>();

  constructor(callFn: AICallFn, config: AIModelConfig, options: AIAssistantOptions = {}) {
    this.callFn = callFn;
    this.config = config;
    this.questionPendingMessage = options.questionPendingMessage;
    this.conversationGoneMessage =
      options.conversationGoneMessage ?? (() => englishErrorMessage('conversation-gone'));
  }

  /**
   * Create a new conversation.
   * @param title - Conversation title
   * @param context - Optional domain-specific context to inject
   * @returns The new conversation
   */
  createConversation(title: string, context?: string): Conversation {
    this.conversationCounter += 1;
    const id = `conv-${Date.now()}-${this.conversationCounter}`;
    const now = new Date().toISOString();

    const conversation: Conversation = {
      id,
      title,
      messages: [],
      context,
      createdAt: now,
      updatedAt: now,
      totalTokens: 0,
    };

    this.conversations.set(id, conversation);
    return conversation;
  }

  /**
   * Hold an already-existing conversation in memory, id and history intact.
   *
   * Conversations outlive this object: they are persisted by the caller and
   * this map starts empty on every VS Code restart, and again whenever an
   * `sandforge.ai.*` setting change rebuilds the assistant. Without a way
   * back in, a stored conversation could only be read, never continued —
   * `chat()` would reject its own id as unknown.
   *
   * @param conversation - The conversation to put back in memory.
   * @returns The conversation now held in memory.
   */
  restoreConversation(conversation: Conversation): Conversation {
    this.conversations.set(conversation.id, conversation);
    return conversation;
  }

  /**
   * Send a user message and get an AI response.
   *
   * The question joins the conversation with its answer, once the answer has
   * come. A question that got none — declined, cut off, empty, or a failed
   * call — is left out: kept, it went out again with the next question, and
   * the answer that came back replied to both.
   *
   * One question at a time per conversation: another asked there before the
   * answer comes is refused, and nothing of it is sent or kept. Questions in
   * two conversations wait at once.
   *
   * A question stopped through `options.signal` is a question that got no
   * answer: the conversation keeps neither it nor an answer that comes after
   * the stop, and takes a question again.
   *
   * @param conversationId - The conversation to continue
   * @param userMessage - The user's message
   * @param options - The signal that stops the question
   * @returns The AI response message
   */
  async chat(
    conversationId: string,
    userMessage: string,
    options: AICallOptions = {},
  ): Promise<ChatMessage> {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) {
      throw new Error(this.conversationGoneMessage());
    }
    if (this.asking.has(conversationId)) {
      throw new Error(this.questionPendingMessage?.() ?? QUESTION_PENDING_MESSAGE);
    }

    const userMsg: ChatMessage = {
      id: messageId('user'),
      role: 'user',
      content: userMessage,
      timestamp: new Date().toISOString(),
    };

    const apiMessages: Array<{ role: ChatRole; content: string }> = [
      { role: 'system', content: this.buildSystemPrompt(conversation.context) },
      ...historyToSend([...conversation.messages, userMsg]).map((msg) => ({
        role: msg.role,
        content: msg.content,
      })),
    ];

    // Call AI provider. Marked in the same turn as the check above, nothing
    // awaited between, so no other question comes in between; answered or
    // failed, the conversation takes a question again.
    const { signal } = options;
    if (signal?.aborted) throw cancelled();
    this.asking.add(conversationId);
    let result: AICallResult;
    try {
      result = await this.callFn(apiMessages, this.config, { signal });
    } finally {
      this.asking.delete(conversationId);
    }
    // An answer that came as the question was stopped is one the user gave
    // up on: kept, the conversation would hold an exchange the page dropped.
    if (signal?.aborted) throw cancelled();

    // Create assistant message
    const assistantMsg: ChatMessage = {
      id: messageId('assistant'),
      role: 'assistant',
      content: result.content,
      timestamp: new Date().toISOString(),
      tokenCount: result.tokenCount,
    };

    // The first exchange kept names the conversation, from its question; a
    // question that got no answer leaves it as it was created.
    const titled = conversation.messages.length === 0 ? titleFromQuestion(userMessage) : '';
    if (titled) conversation.title = titled;
    conversation.messages.push(userMsg, assistantMsg);
    conversation.totalTokens += result.tokenCount;
    conversation.updatedAt = new Date().toISOString();

    return assistantMsg;
  }

  /**
   * Get a specific conversation.
   * @param conversationId - The conversation ID
   * @returns The conversation or undefined
   */
  getConversation(conversationId: string): Conversation | undefined {
    return this.conversations.get(conversationId);
  }

  /**
   * List all conversations.
   * @returns Array of all conversations
   */
  listConversations(): Conversation[] {
    return Array.from(this.conversations.values());
  }

  /**
   * Delete a conversation.
   * @param conversationId - The conversation ID
   * @returns True if deleted
   */
  deleteConversation(conversationId: string): boolean {
    return this.conversations.delete(conversationId);
  }

  /**
   * Clear all conversations.
   */
  clearAll(): void {
    this.conversations.clear();
  }

  private buildSystemPrompt(context?: string): string {
    if (!context) return SYSTEM_PROMPT;
    return `${SYSTEM_PROMPT}\n\nCurrent context:\n${context}`;
  }
}
