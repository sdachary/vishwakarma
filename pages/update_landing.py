import re

with open('landing.html', 'r') as f:
    content = f.read()

# Replace lp-* classes with variant-marketing equivalents
replacements = {
    'lp-wrap': 'wrap variant-marketing',
    'lp-nav': 'nav-bar variant-marketing',
    'lp-nav-item': 'nav-link',
    'lp-hero': 'hero variant-marketing',
    'lp-eyebrow': 'eyebrow variant-marketing',
    'lp-lede': 'lede variant-marketing',
    'lp-cta-row': 'cta-row variant-marketing',
    'lp-proof': 'proof variant-marketing',
    'lp-section': 'section variant-marketing',
    'lp-catalog': 'grid variant-marketing',
    'lp-skel': 'skeleton',
    'lp-steps': 'steps variant-marketing',
    'lp-step': 'step variant-marketing',
    'lp-status': 'status variant-marketing',
    'lp-field': 'form-input',
    'lp-table': 'table variant-marketing',
    'lp-foot': 'foot variant-marketing',
    'lp-status-foot': 'text-muted',
    'lp-nav-compact': 'nav-compact',
    'lp-nav-menu': 'nav-menu',
    'lp-nav-burger': 'nav-burger',
    'lp-nav-panel': 'nav-panel',
    'lp-nav-compact': 'nav-compact',
}

for old, new in replacements.items():
    content = content.replace(f'class="{old}"', f'class="{new}"')
    content = content.replace(f'class="{old} ', f'class="{new} ')
    content = content.replace(f' {old}"', f' {new}"')
    content = content.replace(f' {old} ', f' {new} ')
    content = content.replace(f'.{old}', f'.{new}')
    content = content.replace(f'#{old}', f'#{new}')

# Also update the script references to use the new class names
content = content.replace('lp-skel', 'skeleton')
content = content.replace('lp-field', 'form-input')
content = content.replace('lp-table', 'table')
content = content.replace('lp-wrap', 'wrap variant-marketing')
content = content.replace('lp-nav', 'nav-bar variant-marketing')
content = content.replace('lp-hero', 'hero variant-marketing')
content = content.replace('lp-eyebrow', 'eyebrow variant-marketing')
content = content.replace('lp-lede', 'lede variant-marketing')
content = content.replace('lp-cta-row', 'cta-row variant-marketing')
content = content.replace('lp-proof', 'proof variant-marketing')
content = content.replace('lp-section', 'section variant-marketing')
content = content.replace('lp-catalog', 'grid variant-marketing')
content = content.replace('lp-skel', 'skeleton')
content = content.replace('lp-steps', 'steps variant-marketing')
content = content.replace('lp-step', 'step variant-marketing')
content = content.replace('lp-status', 'status variant-marketing')
content = content.replace('lp-field', 'form-input')
content = content.replace('lp-table', 'table variant-marketing')
content = content.replace('lp-foot', 'foot variant-marketing')
content = content.replace('lp-nav-compact', 'nav-compact')
content = content.replace('lp-nav-menu', 'nav-menu')
content = content.replace('lp-nav-burger', 'nav-burger')
content = content.replace('lp-nav-panel', 'nav-panel')

with open('landing.html', 'w') as f:
    f.write(content)

print("Done")
