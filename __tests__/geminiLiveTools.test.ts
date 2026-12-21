import {
  parseGeminiFunctionArgs,
  toGeminiFunctionDeclarations,
  toGeminiFunctionResponse,
} from '../src/lib/geminiLiveTools';

const tool: any = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'Get weather',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
};

describe('Gemini Live function bridge', () => {
  it('converts the existing tool registry to Gemini functionDeclarations', () => {
    expect(toGeminiFunctionDeclarations([tool])).toEqual([{
      functionDeclarations: [{ name: 'get_weather', description: 'Get weather', parameters: tool.function.parameters }],
    }]);
  });

  it('does not advertise any tools when the existing registry is empty', () => {
    expect(toGeminiFunctionDeclarations([])).toEqual([]);
  });

  it('parses object and JSON-string arguments safely', () => {
    expect(parseGeminiFunctionArgs({ query: 'Malegaon' })).toEqual({ query: 'Malegaon' });
    expect(parseGeminiFunctionArgs('{"query":"Malegaon"}')).toEqual({ query: 'Malegaon' });
    expect(parseGeminiFunctionArgs('{bad json')).toEqual({});
    expect(parseGeminiFunctionArgs(['unexpected'])).toEqual({});
  });

  it('returns successful and failed tool results in Gemini response shape', () => {
    expect(toGeminiFunctionResponse({ id: 'c1', name: 'get_weather' }, { content: '32°C' })).toEqual({
      id: 'c1', name: 'get_weather', response: { result: '32°C' },
    });
    expect(toGeminiFunctionResponse({ id: 'c2', name: 'gmail_search' }, { error: 'not connected' })).toEqual({
      id: 'c2', name: 'gmail_search', response: { result: 'कार्य पूरा नहीं हुआ: not connected' },
    });
  });
});
