import "dotenv/config";
import { TavilySearchResults } from "@langchain/community/tools/tavily_search";
import { ChatOpenAI } from "@langchain/openai";
import { HumanMessage, AIMessage, SystemMessage } from "@langchain/core/messages";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { StateGraph, MessagesAnnotation } from "@langchain/langgraph";
import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { writeFileSync, readFileSync, existsSync, mkdirSync } from "fs";
import { join } from "path";

const weatherForecastTool = tool(
  async ({ city, days = 3 }: { city: string; days?: number }) => {
    const mockWeather = [
      { day: "Today", temp: "72°F", condition: "Sunny" },
      { day: "Tomorrow", temp: "68°F", condition: "Cloudy" },
      { day: "Day 3", temp: "75°F", condition: "Partly Cloudy" }
    ];
    
    const forecast = mockWeather.slice(0, days);
    const result = forecast.map(day => 
      `${day.day}: ${day.temp}, ${day.condition}`
    ).join('\n');
    
    return `${days}-day weather forecast for ${city}:\n${result}`;
  },
  {
    name: "weather_forecast",
    description: "Get a multi-day weather forecast for a city (mock data)",
    schema: z.object({
      city: z.string().describe("The city to get weather forecast for"),
      days: z.number().optional().describe("Number of days to forecast (1-7, default: 3)"),
    }),
  }
);

const openAIApiKey = process.env.OPENAI_API_KEY;
const tavilyApiKey = process.env.TAVILY_API_KEY;

if (!tavilyApiKey) {
  throw new Error("TAVILY_API_KEY is not set");
}
if (!openAIApiKey) {
  throw new Error("OPENAI_API_KEY is not set");
}

// ===== FILE PERSISTENCE TOOLS =====

// Tool to save JSON data to a file
const saveToJsonFileTool = tool(
  async ({ data, filename, directory = "data" }: { data: string; filename: string; directory?: string }) => {
    try {
      // Create directory if it doesn't exist
      const dataDir = join(process.cwd(), directory);
      if (!existsSync(dataDir)) {
        mkdirSync(dataDir, { recursive: true });
      }
      
      // Parse the data to ensure it's valid JSON
      let jsonData;
      try {
        jsonData = JSON.parse(data);
      } catch (parseError) {
        return `Error: Invalid JSON data provided. ${parseError}`;
      }
      
      // Add metadata
      const enrichedData = {
        ...jsonData,
        metadata: {
          saved_at: new Date().toISOString(),
          filename: filename,
          source: "tavily_search_agent"
        }
      };
      
      // Write to file
      const filePath = join(dataDir, `${filename}.json`);
      writeFileSync(filePath, JSON.stringify(enrichedData, null, 2), 'utf8');
      
      return `Successfully saved data to ${filePath}`;
    } catch (error) {
      return `Error saving file: ${error}`;
    }
  },
  {
    name: "save_to_json_file",
    description: "Save JSON data to a file in the data directory. Use this to persist search results or other structured data.",
    schema: z.object({
      data: z.string().describe("The JSON data to save (as a string)"),
      filename: z.string().describe("The filename without extension (e.g., 'f1_search_results')"),
      directory: z.string().optional().describe("Directory to save in (default: 'data')"),
    }),
  }
);

// Tool to read JSON data from a file
const readFromJsonFileTool = tool(
  async ({ filename, directory = "data" }: { filename: string; directory?: string }) => {
    try {
      const filePath = join(process.cwd(), directory, `${filename}.json`);
      
      if (!existsSync(filePath)) {
        return `Error: File ${filePath} does not exist`;
      }
      
      const fileContent = readFileSync(filePath, 'utf8');
      const data = JSON.parse(fileContent);
      
      return JSON.stringify(data, null, 2);
    } catch (error) {
      return `Error reading file: ${error}`;
    }
  },
  {
    name: "read_from_json_file",
    description: "Read JSON data from a file in the data directory.",
    schema: z.object({
      filename: z.string().describe("The filename without extension (e.g., 'f1_search_results')"),
      directory: z.string().optional().describe("Directory to read from (default: 'data')"),
    }),
  }
);

// ===== STRUCTURED TAVILY TOOLS =====

// Create a custom Tavily tool that returns JSON structure with rawJson option
const structuredWebSearchTool = tool(
  async ({ query, maxResults = 5, rawJson = false }: { query: string; maxResults?: number; rawJson?: boolean }) => {
    // Use Tavily API directly for more control over output format
    const tavilyApiKey = process.env.TAVILY_API_KEY;
    
    try {
      const response = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          api_key: tavilyApiKey,
          query: query,
          search_depth: "advanced",
          include_raw_content: true,
          include_images: true,
          include_answer: true,
          max_results: maxResults,
          format_type: "markdown"  // Can be "text" or "markdown"
        }),
      });
      
      if (!response.ok) {
        throw new Error(`Tavily API error: ${response.status}`);
      }
      
      const data = await response.json();
      
      // Create the JSON result
      const jsonResult = JSON.stringify({
        answer: data.answer || "No direct answer found",
        results: data.results?.map((result: any) => ({
          title: result.title,
          url: result.url,
          content: result.content,
          score: result.score,
          raw_content: result.raw_content?.substring(0, 500) + "..." || "",
          images: result.images || []
        })) || [],
        images: data.images || [],
        query: query,
        response_time: data.response_time
      }, null, 2);
      
      // If raw JSON requested, wrap in code blocks to prevent agent reformatting
      if (rawJson) {
        return `\`\`\`json\n${jsonResult}\n\`\`\``;
      }
      
      return jsonResult;
      
    } catch (error) {
      const errorResult = JSON.stringify({ 
        error: `Search failed: ${error}`,
        query: query,
        results: []
      }, null, 2);
      
      if (rawJson) {
        return `\`\`\`json\n${errorResult}\n\`\`\``;
      }
      
      return errorResult;
    }
  },
  {
    name: "structured_web_search",
    description: "Search the web and return structured JSON results. Set rawJson=true to get unformatted JSON output in code blocks. Use when user asks for 'raw JSON', 'JSON format', or 'structured output'.",
    schema: z.object({
      query: z.string().describe("The search query"),
      maxResults: z.number().optional().describe("Maximum number of results (default: 5)"),
      rawJson: z.boolean().optional().describe("Return raw JSON in code blocks (default: false)"),
    }),
  }
);

// 3. Tavily Extract API for structured content extraction from URLs
const extractContentTool = tool(
  async ({ urls, format = "markdown" }: { urls: string[]; format?: "markdown" | "text" }) => {
    const tavilyApiKey = process.env.TAVILY_API_KEY;
    
    try {
      const response = await fetch("https://api.tavily.com/extract", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          api_key: tavilyApiKey,
          urls: urls,
          format: format,
          include_images: true,
          include_favicon: true,
        }),
      });
      
      if (!response.ok) {
        throw new Error(`Tavily Extract API error: ${response.status}`);
      }
      
      const data = await response.json();
      
      // Return structured extracted content
      return JSON.stringify({
        extracted_content: data.results?.map((result: any) => ({
          url: result.url,
          content: result.raw_content,
          images: result.images || [],
          favicon: result.favicon || ""
        })) || [],
        failed_extractions: data.failed_results || [],
        response_time: data.response_time,
        format: format
      }, null, 2);
      
    } catch (error) {
      return JSON.stringify({ 
        error: `Content extraction failed: ${error}`,
        urls: urls,
        extracted_content: []
      }, null, 2);
    }
  },
  {
    name: "extract_content",
    description: "Extract structured content from specific URLs using Tavily's Extract API",
    schema: z.object({
      urls: z.array(z.string()).describe("Array of URLs to extract content from"),
      format: z.enum(["markdown", "text"]).optional().describe("Format for extracted content (default: markdown)"),
    }),
  }
);

// Combine tools - removed structuredTavilySearch to avoid confusion
const tools = [
  structuredWebSearchTool,  // Primary search tool with JSON output
  extractContentTool,       // For extracting content from specific URLs  
  saveToJsonFileTool,       // Save data to JSON files
  readFromJsonFileTool,     // Read data from JSON files
  weatherForecastTool       // Mock weather tool
]; //all the tools are an array
const toolNode = new ToolNode(tools);

const model = new ChatOpenAI({
    model: "gpt-4o-mini", 
    temperature: 0,
}).bindTools(tools); //this makes the model able to use the tools

// Add system instructions to guide tool usage
const SYSTEM_MESSAGE = `You are a helpful assistant with access to web search tools and file persistence capabilities. 

IMPORTANT TOOL USAGE GUIDELINES:
- When users ask for "raw JSON", "JSON format", or "show me the actual JSON", use structured_web_search with rawJson=true
- When users ask for "structured output" or "JSON data" without specifying raw format, use structured_web_search with rawJson=false
- When users ask to "save", "persist", or "store" data, use save_to_json_file tool
- When users ask to "read", "load", or "retrieve" saved data, use read_from_json_file tool
- The structured_web_search tool can return either formatted results or raw JSON in code blocks
- Always respect the user's preference for raw vs formatted output

Available tools:
- structured_web_search: Returns detailed JSON results with titles, URLs, content, scores
- extract_content: Extract content from specific URLs 
- save_to_json_file: Save JSON data to files in the data directory
- read_from_json_file: Read JSON data from files in the data directory
- weather_forecast: Get weather forecasts (mock data)`;

async function callModel(state: typeof MessagesAnnotation.State) {
    // Add system message as first message if not already present
    const messages = state.messages;
    const hasSystemMessage = messages.length > 0 && messages[0] instanceof SystemMessage;
    
    const messagesWithSystem = hasSystemMessage 
        ? messages 
        : [new SystemMessage(SYSTEM_MESSAGE), ...messages];
    
    const response = await model.invoke(messagesWithSystem);
    return { messages: [response] };
}

function shouldContinue({messages}: typeof MessagesAnnotation.State) {
    const lastMessage = messages[messages.length - 1] as AIMessage;

    if (lastMessage.tool_calls?.length){
        return "tools";
    }
    return "__end__";
}

console.log("Starting agent");
const workflow = new StateGraph(MessagesAnnotation)
.addNode("agent", callModel)
.addEdge("__start__", "agent")
.addNode("tools", toolNode)
.addEdge("tools", "agent")
.addConditionalEdges("agent", shouldContinue)

const app = workflow.compile();

// Test with search and persistence
const finalState = await app.invoke({
    messages: [new HumanMessage("Search for information about TypeScript best practices and save the results to a JSON file named 'typescript_best_practices'")]
})

console.log("=== SEARCH AND SAVE RESULTS ===");
console.log(finalState.messages[finalState.messages.length - 1]?.content);

console.log("\n" + "=".repeat(50) + "\n");

const nextState = await app.invoke({
  messages: [...finalState.messages, new HumanMessage("Now read the saved TypeScript data from the file and show me what was stored")],
});
console.log("=== READ SAVED DATA RESULTS ===");
console.log(nextState.messages[nextState.messages.length - 1]?.content);