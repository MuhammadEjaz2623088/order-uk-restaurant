/**
 * Seeds the database with the two restaurants from the frontend plus their
 * menus. Values (prices, sizes, topping groups) mirror order.html and
 * restaurant.html so the API and the static pages agree.
 *
 *   npm run seed          — upserts, keeps existing documents
 *   npm run seed:fresh    — --drop, wipes restaurants/menu items/orders first
 */
import 'dotenv/config';

import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import connectDB, { disconnectDB } from './config/db.js';
import Restaurant from './models/Restaurant.js';
import MenuItem from './models/MenuItem.js';
import Category from './models/Category.js';
import Order from './models/Order.js';
import User from './models/User.js';

const FRESH = process.argv.includes('--drop');

/* ── Shared topping catalogue, grouped exactly as the modal renders them ── */
const VEG_TOPPINGS = [
  { name: 'Cheese', group: 'veg', price: 0 },
  { name: 'Green peppers', group: 'veg', price: 0 },
  { name: 'Tomato', group: 'veg', price: 0 },
  { name: 'Mushrooms', group: 'veg', price: 0 },
  { name: 'Sweetcorn', group: 'veg', price: 0 },
  { name: 'Jalapenos', group: 'veg', price: 0 },
  { name: 'Olives', group: 'veg', price: 0 },
  { name: 'Pineapples', group: 'veg', price: 0 },
  { name: 'Onions', group: 'veg', price: 0 },
];

const MEAT_TOPPINGS = [
  { name: 'Chicken', group: 'meat', price: 0 },
  { name: 'Beef', group: 'meat', price: 0 },
  { name: 'Salami', group: 'meat', price: 0 },
  { name: 'Pepperoni', group: 'meat', price: 0 },
  { name: 'Chicken Tikka', group: 'meat', price: 0 },
  { name: 'Fish', group: 'meat', price: 0 },
];

const SEAFOOD_TOPPINGS = [
  { name: 'Tuna', group: 'seafood', price: 0 },
  { name: 'Anchovies', group: 'seafood', price: 0 },
  { name: 'Prawns', group: 'seafood', price: 0 },
  { name: 'Mussels', group: 'seafood', price: 0 },
];

const PIZZA_TOPPINGS = [...VEG_TOPPINGS, ...MEAT_TOPPINGS, ...SEAFOOD_TOPPINGS];

/* ── Restaurants ── */
const restaurants = [
  {
    name: "McDonald's",
    slug: 'mcdonalds-islamabad',
    tagline: 'F-7 Markaz, Islamabad',
    description:
      'Burgers, chicken, fries and ice cold drinks — delivered from your local McDonald’s.',
    cuisine: ['Burgers', 'American', 'Fast Food'],
    priceLevel: 1,
    logoUrl: 'https://images.unsplash.com/photo-1619881590738-a111d176d906?w=200&h=200&fit=crop&q=80',
    coverImage: 'https://images.unsplash.com/photo-1619881590738-a111d176d906?w=1400&h=340&fit=crop&q=80',
    rating: 4.6,
    reviewCount: 1284,
    status: 'open',
    openingHours: { opens: '06:00', closes: '03:00', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] },
    contact: { phone: '+9251111111111', email: 'islamabad@mcdonalds.example' },
    address: { line1: 'Main Boulevard', city: 'Islamabad', sector: 'F-7 Markaz' },
    location: { type: 'Point', coordinates: [73.0479, 33.6844] },
    delivery: {
      minOrder: 1200,
      deliveryFee: 150,
      freeDeliveryOver: null,
      etaMinMinutes: 15,
      etaMaxMinutes: 30,
      deliveryRadiusKm: 8,
    },
    deliveryAreas: [
      { sector: 'F-7', area: 'F-7 Markaz',   minOrder: 1200, deliveryFee: 150, etaMinutes: 20 },
      { sector: 'G-11', area: 'G-11 Markaz', minOrder: 1200, deliveryFee: 150, etaMinutes: 22 },
      { sector: 'F-10', area: 'Blue Area',    minOrder: 1200, deliveryFee: 150, etaMinutes: 30 },
      { sector: 'F-8', area: 'F-8 Markaz',   minOrder: 1200, deliveryFee: 150, etaMinutes: 28 },
      { sector: 'G-9', area: 'G-9 Markaz',   minOrder: 1200, deliveryFee: 150, etaMinutes: 25 },
    ],
    isAcceptingOrders: true,
    supportsDelivery: true,
    supportsCollection: true,
    isFeatured: true,
    stats: { ordersCompleted: 2841, ratingSum: 5906 },
  },
  {
    name: 'Chef Burgers',
    slug: 'chef-burgers-islamabad',
    tagline: 'Handcrafted Burgers & More',
    description:
      'Smash burgers, loaded fries and thick shakes, pressed to order and delivered hot.',
    cuisine: ['Burgers', 'American', 'Street Food'],
    priceLevel: 2,
    logoUrl: 'https://images.unsplash.com/photo-1577219491135-ce391730fb2c?w=200&h=200&fit=crop&q=80',
    coverImage: 'https://images.unsplash.com/photo-1577219491135-ce391730fb2c?w=1400&h=340&fit=crop&q=80',
    rating: 4.4,
    reviewCount: 617,
    status: 'open',
    openingHours: { opens: '11:00', closes: '23:00', days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] },
    contact: { phone: '+923001234568', email: 'hello@chefburgers.example' },
    address: { line1: 'Street 12, F-7 Markaz', city: 'Islamabad', sector: 'F-7 Markaz' },
    location: { type: 'Point', coordinates: [73.0550, 33.7100] },
    delivery: {
      minOrder: 1200,
      deliveryFee: 150,
      freeDeliveryOver: null,
      etaMinMinutes: 25,
      etaMaxMinutes: 40,
      deliveryRadiusKm: 8,
    },
    deliveryAreas: [
      { sector: 'F-7', area: 'F-7 Markaz',   minOrder: 1200, deliveryFee: 150, etaMinutes: 30 },
      { sector: 'F-7', area: 'F-7 Markaz',   minOrder: 1200, deliveryFee: 150, etaMinutes: 32 },
      { sector: 'F-8', area: 'F-8 Markaz',   minOrder: 1200, deliveryFee: 150, etaMinutes: 38 },
      { sector: 'G-9', area: 'G-9 Markaz',   minOrder: 1200, deliveryFee: 150, etaMinutes: 35 },
    ],
    isAcceptingOrders: true,
    supportsDelivery: true,
    supportsCollection: true,
    isFeatured: true,
    stats: { ordersCompleted: 942, ratingSum: 2715 },
  },
];

/* ── Menus ── */
const mcdonaldsMenu = [
  {
    name: 'Big Mac',
    slug: 'big-mac',
    description:
      'Two beef patties, special sauce, lettuce, cheese, pickles, onions on a sesame seed bun.',
    category: 'burger',
    images: [
      'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
    ],
    basePrice: 1550,
    calories: 550,
    prepTimeMinutes: 8,
    isPopular: true,
    badges: [{ type: 'BEST', label: 'BEST' }],
  },
  {
    name: 'Quarter Pounder with Cheese',
    slug: 'quarter-pounder-with-cheese',
    description:
      'Fresh beef quarter-pound patty, two slices of melted cheese, pickles, onions, ketchup and mustard.',
    category: 'burger',
    images: [
      'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
    ],
    basePrice: 1750,
    calories: 720,
    prepTimeMinutes: 8,
    isPopular: true,
  },
  {
    name: 'McDouble',
    slug: 'mcdouble',
    description:
      'Two beef patties, a slice of American cheese, pickles, onions, ketchup and mustard.',
    category: 'burger',
    images: [
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1626082888503-cdbb10bef288?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1626082888503-cdbb10bef288?w=900&h=900&fit=crop&q=80',
    ],
    calories: 670,
    prepTimeMinutes: 8,
  },
  {
    name: 'McChicken Sandwich',
    slug: 'mcchicken-sandwich',
    description:
      'A crispy, seasoned chicken fillet with shredded lettuce and mayo on a toasted bun.',
    category: 'chicken',
    images: [
      'https://images.unsplash.com/photo-1626082888503-cdbb10bef288?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1567620905732-2d1ec7ab7445?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1626082888503-cdbb10bef288?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1626082888503-cdbb10bef288?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1567620905732-2d1ec7ab7445?w=900&h=900&fit=crop&q=80',
    ],
    calories: 490,
    prepTimeMinutes: 7,
  },
  {
    name: '20 Chicken McNuggets',
    slug: '20-chicken-mcnuggets',
    description: 'Twenty bite-sized chicken nuggets, perfect for sharing (or not).',
    category: 'sides',
    images: [
      'https://images.unsplash.com/photo-1567620905732-2d1ec7ab7445?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1626082888503-cdbb10bef288?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1567620905732-2d1ec7ab7445?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1567620905732-2d1ec7ab7445?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1626082888503-cdbb10bef288?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
    ],
    calories: 380,
    prepTimeMinutes: 6,
    isPopular: true,
  },
  {
    name: 'Potato Wedges',
    slug: 'potato-wedges',
    description: 'Golden potato wedges with a lightly salted, crispy exterior.',
    category: 'sides',
    images: [
      'https://images.unsplash.com/photo-1598515898253-9e3de7eb9d28?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1534375081775-53994a69daeb?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1598515898253-9e3de7eb9d28?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1598515898253-9e3de7eb9d28?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1534375081775-53994a69daeb?w=900&h=900&fit=crop&q=80',
    ],
    calories: 330,
    prepTimeMinutes: 5,
  },
  {
    name: 'Garlic Bread',
    slug: 'garlic-bread',
    description: 'Toasted garlic bread with parsley and a garlic butter spread.',
    category: 'garlic-bread',
    images: [
      'https://images.unsplash.com/photo-1534375081775-53994a69daeb?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1598515898253-9e3de7eb9d28?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496987-b830d87b1e6f?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1534375081775-53994a69daeb?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1534375081775-53994a69daeb?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1598515898253-9e3de7eb9d28?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496987-b830d87b1e6f?w=900&h=900&fit=crop&q=80',
    ],
    calories: 290,
    prepTimeMinutes: 6,
    isVegetarian: true,
    dietary: ['vegetarian'],
  },
  {
    name: 'Happy Meal',
    slug: 'happy-meal',
    description: 'A Big Mac, small fries and a small drink — the little one’s favourite.',
    category: 'happy-meal',
    images: [
      'https://images.unsplash.com/photo-1550307651-1c9f4b06b382?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1550307651-1c9f4b06b382?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1550307651-1c9f4b06b382?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
    ],
    calories: 610,
    prepTimeMinutes: 8,
  },
  {
    name: 'Coca-Cola 330ml',
    slug: 'coca-cola-330ml',
    description: 'Ice cold Coca-Cola.',
    category: 'drinks',
    images: [
      'https://images.unsplash.com/photo-1551526622-4b0c2f5e3e2b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1523362628745-0c100150b504?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1551526622-4b0c2f5e3e2b?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1551526622-4b0c2f5e3e2b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1523362628745-0c100150b504?w=900&h=900&fit=crop&q=80',
    ],
    calories: 139,
    prepTimeMinutes: 1,
    isVegetarian: true,
    dietary: ['vegetarian', 'vegan'],
  },
  {
    name: 'McFlurry',
    slug: 'mcflurry',
    description: 'Soft serve ice cream blended with your choice of sauce or M&Ms.',
    category: 'desserts',
    images: [
      'https://images.unsplash.com/photo-1563805042-7684c019e1cb?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1550307651-1c9f4b06b382?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1563805042-7684c019e1cb?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1563805042-7684c019e1cb?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1550307651-1c9f4b06b382?w=900&h=900&fit=crop&q=80',
    ],
    calories: 350,
    prepTimeMinutes: 3,
    isVegetarian: true,
  },
];

const chefBurgersMenu = [
  {
    name: 'Classic Smash Burger',
    slug: 'classic-smash-burger',
    description: 'Double smashed beef, American cheese, pickles, house sauce in a brioche bun.',
    category: 'burger',
    images: [
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
    ],
    calories: 780,
    prepTimeMinutes: 12,
    isPopular: true,
    badges: [{ type: 'BEST', label: 'BEST' }],
  },
  {
    name: 'Bacon & Cheddar',
    slug: 'bacon-cheddar',
    description: 'Smashed beef, crisp bacon, mature cheddar, BBQ sauce and crispy onions.',
    category: 'burger',
    images: [
      'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1639024471283-03518883c2b1?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1639024471283-03518883c2b1?w=900&h=900&fit=crop&q=80',
    ],
    calories: 910,
    prepTimeMinutes: 13,
    isPopular: true,
  },
  {
    name: 'Crispy Chicken Burger',
    slug: 'crispy-chicken-burger',
    description: 'Buttermilk-marinated chicken thigh, slaw and chipotle mayo.',
    category: 'burger',
    images: [
      'https://images.unsplash.com/photo-1626082888503-cdbb10bef288?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1567620905732-2d1ec7ab7445?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1626082888503-cdbb10bef288?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1626082888503-cdbb10bef288?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1567620905732-2d1ec7ab7445?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=900&h=900&fit=crop&q=80',
    ],
    calories: 820,
    prepTimeMinutes: 12,
  },
  {
    name: 'Halloumi & Veg Burger',
    slug: 'halloumi-veg-burger',
    description: 'Griddled halloumi, roasted peppers, red onion and herb mayo in a seeded bun.',
    category: 'burger',
    images: [
      'https://images.unsplash.com/photo-1520072959219-c595dc870360?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1604382355076-af4b0eb60143?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1520072959219-c595dc870360?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1520072959219-c595dc870360?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1604382355076-af4b0eb60143?w=900&h=900&fit=crop&q=80',
    ],
    calories: 640,
    prepTimeMinutes: 11,
    isVegetarian: true,
    dietary: ['vegetarian'],
  },
  {
    name: 'Loaded Cheese Fries',
    slug: 'loaded-cheese-fries',
    description: 'Skin-on fries under molten cheese sauce, jalapeños and spring onion.',
    category: 'sides',
    images: [
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1598515898253-9e3de7eb9d28?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1639024471283-03518883c2b1?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1598515898253-9e3de7eb9d28?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1639024471283-03518883c2b1?w=900&h=900&fit=crop&q=80',
    ],
    calories: 690,
    prepTimeMinutes: 8,
    isPopular: true,
    isVegetarian: true,
    dietary: ['vegetarian'],
  },
  {
    name: 'Skin-on Fries',
    slug: 'skin-on-fries',
    description: 'Thick cut fries, twice fried and lightly salted.',
    category: 'sides',
    images: [
      'https://images.unsplash.com/photo-1573080496987-b03d02e17d4f?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1598515898253-9e3de7eb9d28?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1573080496987-b03d02e17d4f?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1573080496987-b03d02e17d4f?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1598515898253-9e3de7eb9d28?w=900&h=900&fit=crop&q=80',
    ],
    calories: 380,
    prepTimeMinutes: 6,
    isVegetarian: true,
    dietary: ['vegetarian', 'vegan'],
  },
  {
    name: 'Onion Rings',
    slug: 'onion-rings',
    description: 'Beer-battered onion rings with smoky BBQ dip.',
    category: 'sides',
    images: [
      'https://images.unsplash.com/photo-1639024471283-03518883c2b1?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496987-b03d02e17d4f?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1598515898253-9e3de7eb9d28?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1639024471283-03518883c2b1?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1639024471283-03518883c2b1?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1573080496987-b03d02e17d4f?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1598515898253-9e3de7eb9d28?w=900&h=900&fit=crop&q=80',
    ],
    calories: 540,
    prepTimeMinutes: 7,
    isVegetarian: true,
  },
  {
    name: 'Thick Shake',
    slug: 'thick-shake',
    description: 'Hand-spun vanilla, chocolate or strawberry thick shake.',
    category: 'drinks',
    images: [
      'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1551526622-4b0c2f5e3e2b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1523362628745-0c100150b504?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1551526622-4b0c2f5e3e2b?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1523362628745-0c100150b504?w=900&h=900&fit=crop&q=80',
    ],
    calories: 420,
    prepTimeMinutes: 4,
    isVegetarian: true,
  },
  {
    name: 'Sparkling Water 330ml',
    slug: 'sparkling-water-330ml',
    description: 'Light, crisp sparkling water.',
    category: 'drinks',
    images: [
      'https://images.unsplash.com/photo-1523362628745-0c100150b504?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1551526622-4b0c2f5e3e2b?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1523362628745-0c100150b504?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1523362628745-0c100150b504?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1572490122747-3968b75cc699?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1551526622-4b0c2f5e3e2b?w=900&h=900&fit=crop&q=80',
    ],
    calories: 0,
    prepTimeMinutes: 1,
    isVegetarian: true,
    dietary: ['vegetarian', 'vegan'],
  },
  {
    name: 'Chocolate Brownie',
    slug: 'chocolate-brownie',
    description: 'Warm fudge brownie with a molten centre and vanilla sauce.',
    category: 'desserts',
    images: [
      'https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1563805042768-c83837c9c89a?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1550307651-1c9f4b06b382?w=900&h=900&fit=crop&q=80',
    ],
    image: 'https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=900&h=900&fit=crop&q=80',
    gallery: [
      'https://images.unsplash.com/photo-1606313564200-e75d5e30476c?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1563805042768-c83837c9c89a?w=900&h=900&fit=crop&q=80',
      'https://images.unsplash.com/photo-1550307651-1c9f4b06b382?w=900&h=900&fit=crop&q=80',
    ],
    calories: 460,
    prepTimeMinutes: 5,
    isVegetarian: true,
    dietary: ['vegetarian'],
  },
];

/* ── The three pizzas from order.html, with the exact data-prices payloads ── */
  const pizzaTemplates = [
    {
      name: 'Deluxe Pizza',
      slug: 'deluxe-pizza',
      description:
        'Premium toppings of pepperoni, jalapeños, caramelised onions, roasted peppers and double mozzarella on a crispy stone-baked base.',
       images: [
        'https://images.unsplash.com/photo-1513104890138-7c749659a591?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800&h=800&fit=crop&q=80',
      ],
      image: 'https://images.unsplash.com/photo-1513104890138-7c749659a591?w=800&h=800&fit=crop&q=80',
      gallery: [
        'https://images.unsplash.com/photo-1513104890138-7c749659a591?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800&h=800&fit=crop&q=80',
      ],
      basePrice: 2100,
      prices: { Small: 2000, Medium: 2450, Large: 3050, 'X-Large': 3700 },
      badges: [{ type: 'BEST', label: 'BEST' }],
      isPopular: true,
    },
    {
      name: 'Tandoori Pizza',
      slug: 'tandoori-pizza',
      description:
        'Tandoori-spiced chicken, green peppers, red onions, fresh coriander and tikka masala drizzle on a naan-style crust.',
      images: [
        'https://images.unsplash.com/photo-1604382355076-af4b0eb60143?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=800&h=800&fit=crop&q=80',
      ],
      image: 'https://images.unsplash.com/photo-1604382355076-af4b0eb60143?w=800&h=800&fit=crop&q=80',
      gallery: [
        'https://images.unsplash.com/photo-1604382355076-af4b0eb60143?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1586190848861-99aa4a171e90?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1553979459-d2229ba7433b?w=800&h=800&fit=crop&q=80',
      ],
      basePrice: 2350,
      prices: { Small: 2400, Medium: 3050, Large: 3700, 'X-Large': 4300 },
      badges: [{ type: 'SPICY', label: 'SPICY' }],
      isPopular: true,
      dietary: ['spicy'],
    },
    {
      name: 'Margherita Classic',
      slug: 'margherita-classic',
      description:
        'San Marzano tomato sauce, buffalo mozzarella, fresh basil and a drizzle of extra-virgin olive oil. Simply perfect.',
      images: [
        'https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1513104890138-7c749659a591?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1604382355076-af4b0eb60143?w=800&h=800&fit=crop&q=80',
      ],
      image: 'https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=800&h=800&fit=crop&q=80',
      gallery: [
        'https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1513104890138-7c749659a591?w=800&h=800&fit=crop&q=80',
        'https://images.unsplash.com/photo-1604382355076-af4b0eb60143?w=800&h=800&fit=crop&q=80',
      ],
      basePrice: 1950,
      prices: { Small: 2000, Medium: 2450, Large: 3050, 'X-Large': 3700 },
      isVegetarian: true,
      dietary: ['vegetarian'],
    },
  ];

/* ── Runner ── */
export const run = async () => {
  try {
    await connectDB();
    console.log('[seed] connected');

    if (FRESH) {
      await Promise.all([
        Restaurant.deleteMany({}),
        MenuItem.deleteMany({}),
        Order.deleteMany({}),
      ]);
      console.log('[seed] cleared restaurants, menu items and orders');
    }

    /* A demo account matching the frontend's stored user */
    await User.updateOne(
      { email: 'demo@orderuk.com' },
      {
        $setOnInsert: {
          name: 'Muhammad',
          email: 'demo@orderuk.com',
          password: 'orderuk123',
          phone: '+923001234567',
          role: 'customer',
        },
      },
      { upsert: true }
    );

    const savedRestaurants = [];

    for (const data of restaurants) {
      const restaurant = await Restaurant.findOneAndUpdate(
        { slug: data.slug },
        { $set: data },
        { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
      );
      savedRestaurants.push(restaurant);
      console.log(`[seed] restaurant: ${restaurant.name} (${restaurant.slug})`);
    }

    const mcdonalds = savedRestaurants.find((r) => r.slug === 'mcdonalds-islamabad');
    const chefBurgers = savedRestaurants.find((r) => r.slug === 'chef-burgers-islamabad');

    let itemCount = 0;

    /* Burgers, sides, drinks, desserts */
    for (const [restaurant, menu] of [
      [mcdonalds, mcdonaldsMenu],
      [chefBurgers, chefBurgersMenu],
    ]) {
      for (const item of menu) {
        await MenuItem.findOneAndUpdate(
          { restaurant: restaurant._id, slug: item.slug },
          { $set: { ...item, restaurant: restaurant._id } },
          { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );
        itemCount += 1;
      }
    }

    /* Pizzas live on McDonald's in this dataset, with sizes and free toppings */
    for (const template of pizzaTemplates) {
      const sizes = Object.entries(template.prices).map(([name, price]) => ({
        name,
        price,
        serves: { Small: 1, Medium: 2, Large: 3, 'X-Large': 4 }[name] || 1,
      }));

      await MenuItem.findOneAndUpdate(
        { restaurant: mcdonalds._id, slug: template.slug },
        {
          $set: {
            restaurant: mcdonalds._id,
            name: template.name,
            slug: template.slug,
            description: template.description,
            category: 'pizza',
            images: template.images,
            image: template.image,
            gallery: template.gallery,
            basePrice: template.basePrice,
            isPizza: true,
            sizes,
            defaultSize: 'Medium',
            toppings: PIZZA_TOPPINGS,
            maxFreeToppings: 4,
            /* Matches the three pre-checked items in the customise modal */
            defaultToppings: ['Cheese', 'Onions', 'Tuna'],
            badges: template.badges || [],
            dietary: template.dietary || [],
            isPopular: template.isPopular || false,
            isVegetarian: template.isVegetarian || false,
            prepTimeMinutes: 18,
          },
        },
        { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
      );
      itemCount += 1;
    }

    /* One in-flight order so /api/orders/track/:orderNumber returns data */
    const tandoori = await MenuItem.findOne({ restaurant: mcdonalds._id, slug: 'tandoori-pizza' }).lean();
    if (tandoori) {
      const order = new Order({
        orderNumber: 'ORD-DEMO1',
        restaurant: mcdonalds._id,
        restaurantName: mcdonalds.name,
        items: [
          {
            menuItem: tandoori._id,
            name: tandoori.name,
             image: tandoori.image || tandoori.images?.[0] || '',
            category: tandoori.category,
            quantity: 1,
            unitPrice: 2350,
            size: { name: 'Medium', price: 2350 },
            toppings: [
              { name: 'Cheese', group: 'veg', price: 0 },
              { name: 'Onions', group: 'veg', price: 0 },
              { name: 'Tuna', group: 'seafood', price: 0 },
            ],
            toppingsTotal: 0,
            lineTotal: 3050,
          },
          {
            menuItem: (await MenuItem.findOne({ restaurant: mcdonalds._id, slug: 'coca-cola-330ml' }))._id,
            name: 'Coca-Cola 330ml',
            image: 'https://images.unsplash.com/photo-1551526622-4b0c2f5e3e2b?w=900&h=900&fit=crop&q=80',
            category: 'drinks',
            quantity: 1,
            toppings: [],
            toppingsTotal: 0,
            lineTotal: 550,
          },
        ],
        deliveryType: 'delivery',
        sector: 'F-7',
        deliveryAddress: { line1: '18 Commercial Street', city: 'Islamabad', sector: 'F-7 Markaz' },
        contact: { name: 'Muhammad', phone: '+923001234567', email: 'demo@orderuk.com' },
        payment: { method: 'card', status: 'paid', paidAt: new Date(), transactionRef: 'DEMO-TXN-001' },
        status: 'Preparing Food',
        statusHistory: [
          { status: 'Order Placed', at: new Date(Date.now() - 18 * 60 * 1000) },
          { status: 'Preparing Food', at: new Date(Date.now() - 12 * 60 * 1000) },
        ],
        eta: { minutes: 30, promisedAt: new Date(Date.now() + 12 * 60 * 1000) },
        driver: { name: 'Daniel R.', phone: '+923155500123', vehicle: 'Silver Honda e-Scooter' },
      });

      order.calculateTotals(mcdonalds);
      await Order.findOneAndUpdate({ orderNumber: 'ORD-DEMO1' }, order, { upsert: true });
    }

    /* ── Categories ────────────────────────────────────────────────────
       MenuItem stores its category as a slug string, but the storefront's
       category strip, /api/catalog and the admin's category CRUD all read
       the Category collection. Without these rows the API would serve an
       empty category list and the home page would have no category tiles at
       all, so they are derived from the distinct slugs actually in use.

       Existing rows are updated rather than recreated, so re-running the seed
       does not orphan the products pointing at each slug. */
    const slugsInUse = [...new Set(
      (await MenuItem.find({}).select('category').lean()).map((m) => m.category).filter(Boolean)
    )].sort();

    const DISPLAY_NAMES = {
      burger: 'Burgers',
      chicken: 'Chicken',
      'garlic-bread': 'Garlic Bread',
      'happy-meal': 'Happy Meals',
      sides: 'Sides',
      drinks: 'Drinks',
      desserts: 'Desserts',
      pizza: 'Pizza',
      tandoori: 'Tandoori',
    };

    await Promise.all(
      slugsInUse.map((slug, index) =>
        Category.updateOne(
          { slug },
          {
            $set: {
              name: DISPLAY_NAMES[slug] || slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
              slug,
              sortOrder: index,
              isActive: true,
            },
            /* Point every product at its category row so the dashboard can
               join on categoryId instead of matching slugs by hand. */
            ...( { $setOnInsert: { restaurantCount: 0 } } ),
          },
          { upsert: true }
        )
      )
    );

    /* Backfill categoryId on the menu items. */
    const categories = await Category.find({}).lean();
    const bySlug = new Map(categories.map((c) => [c.slug, c._id]));
    await Promise.all(
      (await MenuItem.find({}).select('_id category').lean()).map((item) =>
        bySlug.has(item.category)
          ? MenuItem.updateOne({ _id: item._id }, { $set: { categoryId: bySlug.get(item.category) } })
          : null
      )
    );

    console.log(`[seed] ${savedRestaurants.length} restaurants, ${itemCount} menu items, ${categories.length} categories`);
    console.log('[seed] demo user: demo@orderuk.com / orderuk123');
    console.log('[seed] demo order: ORD-DEMO1 (Preparing Food)');
    console.log('[seed] done');
  } catch (err) {
    console.error('[seed] failed:', err);
    process.exitCode = 1;
  } finally {
    if (mongoose.connection.readyState === 1) await disconnectDB();
  }
};

/* Exported so tests and future scripts can reuse the fixtures. */
export { restaurants, mcdonaldsMenu, chefBurgersMenu, pizzaTemplates, PIZZA_TOPPINGS };

/* Only seed when run directly — importing this file must have no side effects. */
const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) run();

export default run;
