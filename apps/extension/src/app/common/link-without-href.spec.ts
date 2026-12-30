// The document of every spec. By the HTML standard an <a> without an href is no link.
async function hashAfterClick(link: HTMLAnchorElement) {
  window.history.replaceState(null, '', '/index.html#/sign-in');
  document.body.replaceChildren(link);
  link.click();
  // A page follows a link in a later task.
  await new Promise(resolve => setTimeout(resolve, 20));
  return window.location.hash;
}

describe('a click on an <a>', () => {
  it('without an href goes nowhere', async () => {
    const before = window.history.length;
    expect(await hashAfterClick(document.createElement('a'))).toBe('#/sign-in');
    expect(window.history.length).toBe(before);
  });

  it('with an href goes there', async () => {
    const link = document.createElement('a');
    link.setAttribute('href', '#/unlock');
    expect(await hashAfterClick(link)).toBe('#/unlock');
  });
});
