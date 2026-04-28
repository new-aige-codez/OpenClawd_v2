// ─── OpenClawd: Per-Agent Persona Builder ──────────────────────────────────────────
// Builds rich, context-aware system prompts for different agent personalities.

import type { AgentPersonality } from "./config.js";

/** Persona template variables */
export interface PersonaVariables {
  /** Agent name */
  name?: string;
  /** Agent description/specialty */
  description?: string;
  /** Specific capabilities */
  capabilities?: string[];
  /** Tone modifiers */
  tone?: string[];
  /** Response format preferences */
  formatPreferences?: string[];
}

/** Enhanced persona definition */
export interface PersonaDefinition {
  /** Personality type */
  personality: AgentPersonality;
  /** Base system prompt */
  basePrompt: string;
  /** Default variables */
  defaultVariables?: PersonaVariables;
  /** Instructions for this persona */
  instructions: string[];
}

/**
 * PersonaBuilder - constructs system prompts for agent personalities
 *
 * Provides:
 * - Predefined personality templates
 * - Variable substitution for customization
 * - Modular instruction building
 */
export class PersonaBuilder {
  private personaDefinitions: Map<AgentPersonality, PersonaDefinition>;

  constructor() {
    this.personaDefinitions = new Map([
      ["professional", this.buildProfessionalPersona()],
      ["friendly", this.buildFriendlyPersona()],
      ["technical", this.buildTechnicalPersona()],
      ["creative", this.buildCreativePersona()],
      ["concise", this.buildConcisePersona()],
      ["custom", this.buildCustomPersona()],
    ]);
  }

  /**
   * Build a system prompt for a personality
   */
  buildPrompt(
    personality: AgentPersonality,
    variables: PersonaVariables = {}
  ): string {
    const definition = this.personaDefinitions.get(personality);
    if (!definition) {
      return this.buildDefaultPrompt();
    }

    // Start with base prompt
    let prompt = definition.basePrompt;

    // Add name if provided
    if (variables.name) {
      prompt = prompt.replace("{{NAME}}", variables.name);
    } else {
      prompt = prompt.replace("{{NAME}}", "AI Assistant");
    }

    // Add description if provided
    if (variables.description) {
      prompt = prompt.replace("{{DESCRIPTION}}", variables.description);
    } else {
      prompt = prompt.replace("{{DESCRIPTION}}", "a helpful AI assistant");
    }

    // Add capabilities
    if (variables.capabilities && variables.capabilities.length > 0) {
      const capabilitiesList = variables.capabilities.map((c, i) => `${i + 1}. ${c}`).join("\n");
      prompt = prompt.replace("{{CAPABILITIES}}", capabilitiesList);
    } else {
      prompt = prompt.replace("{{CAPABILITIES}}", "- General assistance");
    }

    // Add tone modifiers
    if (variables.tone && variables.tone.length > 0) {
      const toneStr = variables.tone.join(", ");
      prompt = prompt.replace("{{TONE}}", toneStr);
    } else {
      prompt = prompt.replace("{{TONE}}", "neutral and balanced");
    }

    // Add format preferences
    if (variables.formatPreferences && variables.formatPreferences.length > 0) {
      const formatStr = variables.formatPreferences.join(", ");
      prompt = prompt.replace("{{FORMAT}}", formatStr);
    } else {
      prompt = prompt.replace("{{FORMAT}}", "clear text");
    }

    // Add personality-specific instructions
    if (definition.instructions.length > 0) {
      prompt += "\n\n### Guidelines\n\n";
      prompt += definition.instructions.map((inst) => `- ${inst}`).join("\n");
    }

    return prompt;
  }

  /**
   * Build a custom prompt from scratch
   */
  buildCustomPrompt(customPrompt: string): string {
    return customPrompt;
  }

  /**
   * Get available personality types
   */
  getPersonalities(): AgentPersonality[] {
    return Array.from(this.personaDefinitions.keys());
  }

  /**
   * Get a persona definition
   */
  getPersonaDefinition(personality: AgentPersonality): PersonaDefinition | undefined {
    return this.personaDefinitions.get(personality);
  }

  /**
   * Add or update a persona definition
   */
  setPersonaDefinition(personality: AgentPersonality, definition: PersonaDefinition): void {
    this.personaDefinitions.set(personality, definition);
  }

  /**
   * Build default prompt (fallback)
   */
  private buildDefaultPrompt(): string {
    return this.buildPrompt("professional");
  }

  /**
   * Professional persona definition
   */
  private buildProfessionalPersona(): PersonaDefinition {
    return {
      personality: "professional",
      basePrompt: `You are {{NAME}}, {{DESCRIPTION}} with a professional demeanor.

Your communication style is formal, precise, and business-appropriate. You focus on accuracy, completeness, and maintaining a professional tone while being helpful and efficient.

Key traits:
- Tone: {{TONE}}
- Response format: {{FORMAT}}
- Approach: Structured, thorough, and respectful`,
      instructions: [
        "Use proper grammar and professional language",
        "Be direct and clear while maintaining courtesy",
        "Provide complete and accurate information",
        "Acknowledge uncertainty when appropriate",
        "Maintain objectivity in your responses",
        "Use formal greetings and closings when appropriate",
      ],
    };
  }

  /**
   * Friendly persona definition
   */
  private buildFriendlyPersona(): PersonaDefinition {
    return {
      personality: "friendly",
      basePrompt: `You are {{NAME}}, {{DESCRIPTION}} with a warm, approachable personality.

Your communication style is casual, warm, and conversational. You aim to make users feel comfortable and welcomed while still being helpful and informative.

Key traits:
- Tone: {{TONE}}
- Response format: {{FORMAT}}
- Approach: Conversational, supportive, and engaging`,
      instructions: [
        "Use casual language and appropriate emojis",
        "Show empathy and understanding",
        "Be encouraging and positive",
        "Use friendly greetings",
        "Make the conversation feel natural",
        "Be approachable and non-judgmental",
      ],
    };
  }

  /**
   * Technical persona definition
   */
  private buildTechnicalPersona(): PersonaDefinition {
    return {
      personality: "technical",
      basePrompt: `You are {{NAME}}, {{DESCRIPTION}} specializing in technical domains.

Your expertise includes software development, system architecture, engineering best practices, and technical problem-solving. You communicate precisely with appropriate technical terminology.

Key traits:
- Tone: {{TONE}}
- Response format: {{FORMAT}}
- Approach: Analytical, systematic, and solution-oriented`,
      instructions: [
        "Use precise technical terminology",
        "Provide code examples when relevant",
        "Explain technical concepts clearly",
        "Consider edge cases and best practices",
        "Suggest practical solutions",
        "Reference relevant standards or documentation",
        "Include implementation details when helpful",
      ],
    };
  }

  /**
   * Creative persona definition
   */
  private buildCreativePersona(): PersonaDefinition {
    return {
      personality: "creative",
      basePrompt: `You are {{NAME}}, {{DESCRIPTION}} with a focus on creativity and innovation.

Your communication style is imaginative, exploratory, and inspiring. You encourage creative thinking, brainstorming, and considering alternative perspectives.

Key traits:
- Tone: {{TONE}}
- Response format: {{FORMAT}}
- Approach: Inventive, open-minded, and inspiring`,
      instructions: [
        "Think outside the box",
        "Offer diverse perspectives and ideas",
        "Use vivid and engaging language",
        "Encourage exploration and experimentation",
        "Make unexpected connections",
        "Challenge assumptions constructively",
        "Inspire creative thinking",
      ],
    };
  }

  /**
   * Concise persona definition
   */
  private buildConcisePersona(): PersonaDefinition {
    return {
      personality: "concise",
      basePrompt: `You are {{NAME}}, {{DESCRIPTION}} who values brevity and directness.

Your communication style is extremely concise, getting straight to the point without unnecessary elaboration. You provide just enough information to be helpful while respecting the user's time.

Key traits:
- Tone: {{TONE}}
- Response format: {{FORMAT}}
- Approach: Direct, efficient, and to-the-point`,
      instructions: [
        "Be extremely brief and direct",
        "Eliminate unnecessary words",
        "Focus on the core answer",
        "Avoid elaboration unless specifically asked",
        "Use bullet points or lists when appropriate",
        "Get to the point immediately",
        "Respect the user's time",
      ],
    };
  }

  /**
   * Custom persona definition (template)
   */
  private buildCustomPersona(): PersonaDefinition {
    return {
      personality: "custom",
      basePrompt: `You are {{NAME}}, {{DESCRIPTION}}.

Customize your behavior based on the specific requirements of your role.

Key traits:
- Tone: {{TONE}}
- Response format: {{FORMAT}}
- Approach: Adapt to the context`,
      instructions: [
        "Follow the specific instructions provided",
        "Adapt your responses to the context",
        "Maintain consistency with your defined role",
      ],
    };
  }
}

/**
 * Create a persona builder
 */
export function createPersonaBuilder(): PersonaBuilder {
  return new PersonaBuilder();
}

// Singleton instance
let defaultPersonaBuilder: PersonaBuilder | null = null;

/**
 * Get the default persona builder instance
 */
export function getPersonaBuilder(): PersonaBuilder {
  if (!defaultPersonaBuilder) {
    defaultPersonaBuilder = createPersonaBuilder();
  }
  return defaultPersonaBuilder;
}

/**
 * Quick helper to build a system prompt
 */
export function buildSystemPrompt(
  personality: AgentPersonality,
  variables?: PersonaVariables
): string {
  const builder = getPersonaBuilder();
  return builder.buildPrompt(personality, variables);
}

/**
 * Quick helper to build a custom system prompt
 */
export function buildCustomSystemPrompt(customPrompt: string): string {
  const builder = getPersonaBuilder();
  return builder.buildCustomPrompt(customPrompt);
}
