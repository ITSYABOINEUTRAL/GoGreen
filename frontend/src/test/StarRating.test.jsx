import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import StarRating from '../components/StarRating';

describe('StarRating (#1184)', () => {
  it('renders 5 stars by default', () => {
    render(<StarRating value={3} />);
    const rating = screen.getByRole('img', { name: 'Rated 3 out of 5' });
    const stars = rating.querySelectorAll('.star');
    expect(stars.length).toBe(5);
    expect(rating.querySelectorAll('.star-filled')).toHaveLength(3);
  });

  it('value=5 renders all 5 filled stars', () => {
    const { container } = render(<StarRating value={5} />);
    expect(container.querySelectorAll('.star-filled')).toHaveLength(5);
  });

  it('rounds a fractional rating to the nearest whole star', () => {
    const { container } = render(<StarRating value={3.5} />);
    expect(container.querySelectorAll('.star-filled')).toHaveLength(4);
  });

  it('rounds 4.9 up to five filled stars', () => {
    const { container } = render(<StarRating value={4.9} />);
    expect(container.querySelectorAll('.star-filled')).toHaveLength(5);
  });

  it('shows the review count when it is zero', () => {
    render(<StarRating value={0} count={0} />);
    expect(screen.getByText('(0)')).toBeInTheDocument();
  });

  it('shows formatted score and count when count>0', () => {
    render(<StarRating value={4.2} count={17} />);
    expect(screen.getByText('(17)')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Rated 4.2 out of 5' })).toBeInTheDocument();
  });

  it('calls onChange with the clicked star value (interactive mode)', () => {
    const onChange = vi.fn();
    render(<StarRating value={2} onChange={onChange} />);
    fireEvent.click(screen.getByRole('radio', { name: '5 stars' }));
    expect(onChange).toHaveBeenCalledWith(5);
  });

  it('does not crash with value=0 and no count prop', () => {
    const { container } = render(<StarRating value={0} />);
    expect(container.firstChild).not.toBeNull();
  });
});
