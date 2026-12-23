import { AnalyticsClient } from './client';

// HACK -- Cat21: one group and one people object for every call, so a test
// reads what the client set on them.
const mockGroup = { set: vi.fn() };
const mockPeople = { set: vi.fn() };

export const mockExternalAnalyticsClient = {
  track: vi.fn(),
  identify: vi.fn(),
  setGroup: vi.fn(),
  getGroup: vi.fn(() => mockGroup),
  getPeople: vi.fn(() => mockPeople),
};

describe('AnalyticsClient', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });
  it('should be able to track all events with default properties', () => {
    const analytics = AnalyticsClient({
      client: mockExternalAnalyticsClient,
      defaultProperties: { platform: 'web' },
    });

    analytics.track('background_analytics_schema_fail');
    analytics.screen('/home/screen');

    expect(mockExternalAnalyticsClient.track).toHaveBeenCalledWith(
      'background_analytics_schema_fail',
      {
        platform: 'web',
      }
    );

    expect(mockExternalAnalyticsClient.track).toHaveBeenCalledWith('screen_view', {
      screen_name: '/home/screen',
      platform: 'web',
    });
  });

  it('should be able to track group and identify with default traits', async () => {
    const analytics = AnalyticsClient({
      client: mockExternalAnalyticsClient,
      defaultTraits: { user: 'test' },
    });

    await analytics.identify('1df3_34j3');
    // HACK -- Cat21: identify never sets a group, group does, with the traits
    // it is given.
    expect(mockExternalAnalyticsClient.setGroup).not.toHaveBeenCalled();
    analytics.group('1df3_34j3', { plan: 'basic' });

    expect(mockExternalAnalyticsClient.identify).toHaveBeenCalledWith('1df3_34j3');
    expect(mockPeople.set).toHaveBeenCalledWith({
      user: 'test',
    });

    expect(mockExternalAnalyticsClient.setGroup).toHaveBeenCalledWith('company', '1df3_34j3');
    expect(mockExternalAnalyticsClient.getGroup).toHaveBeenCalledWith('company', '1df3_34j3');
    expect(mockGroup.set).toHaveBeenCalledWith('plan', JSON.stringify('basic'));
  });

  it('should enforce snake case for untyped track', () => {
    const client = AnalyticsClient({
      client: mockExternalAnalyticsClient,
      defaultProperties: { platform: 'web' },
    });

    // HACK -- Cat21: untypedTrack is synchronous, so it throws and returns
    // nothing to await.
    expect(() => client.untypedTrack('InvalidEventName', { some: 'property' })).toThrow(
      'Event must be snake_case'
    );
    expect(() =>
      client.untypedTrack('Another Invalid Event Name', { another: 'property' })
    ).toThrow('Event must be snake_case');
    expect(mockExternalAnalyticsClient.track).not.toHaveBeenCalled();

    client.untypedTrack('valid_event_name', { some: 'property' });
    expect(mockExternalAnalyticsClient.track).toHaveBeenCalledWith('valid_event_name', {
      some: 'property',
      platform: 'web',
    });
  });
});
